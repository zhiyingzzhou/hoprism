package diff

import (
	"fmt"
	"hash/maphash"
	"strings"
	"sync"
)

type opKind uint8

const (
	opEqual opKind = iota
	opDelete
	opInsert
)

type lineOp struct {
	kind opKind
	text string
}

type hashedLine struct {
	hash uint64
	text string
}

var (
	hashSeed = maphash.MakeSeed()
	vecPool  = sync.Pool{
		New: func() any {
			s := make([]int, 0, 8192)
			return &s
		},
	}
)

func borrowVec(n int) (*[]int, []int) {
	ptr := vecPool.Get().(*[]int)
	s := *ptr
	if cap(s) < n {
		s = make([]int, n)
	} else {
		s = s[:n]
	}
	for i := range s {
		s[i] = -1
	}
	*ptr = s
	return ptr, s
}

func returnVec(ptr *[]int) {
	if cap(*ptr) <= 32768 {
		vecPool.Put(ptr)
	}
}

// Unified computes a standard unified diff between before and after.
// It trims identical byte prefix/suffix before splitting lines, hashes differing
// lines with maphash, uses Histogram anchors on large diffs, pools Myers scratch
// slices, and truncates output at maxBytes when > 0.
func Unified(fromLabel, toLabel, before, after string, contextLines, maxBytes int) (diff string, added, removed int, truncated bool) {
	if before == after {
		return "", 0, 0, false
	}
	if contextLines < 0 {
		contextLines = 3
	}
	if strings.IndexByte(before, '\r') >= 0 {
		before = strings.ReplaceAll(before, "\r\n", "\n")
	}
	if strings.IndexByte(after, '\r') >= 0 {
		after = strings.ReplaceAll(after, "\r\n", "\n")
	}
	before = strings.TrimSuffix(before, "\n")
	after = strings.TrimSuffix(after, "\n")
	if before == after {
		return "", 0, 0, false
	}
	origBeforeEmpty := before == ""
	origAfterEmpty := after == ""

	// Byte-level prefix trim aligned on line boundaries (0 allocs on identical prefix).
	minLen := min(len(before), len(after))
	prefByte := 0
	for prefByte < minLen && before[prefByte] == after[prefByte] {
		prefByte++
	}
	// Roll back to the start of the differing line (right after '\n').
	if prefByte < len(before) || prefByte < len(after) {
		for prefByte > 0 && before[prefByte-1] != '\n' {
			prefByte--
		}
	}
	prefixLineCount := 0
	if prefByte > 0 {
		prefixLineCount = strings.Count(before[:prefByte], "\n")
	}

	remBefore := before[prefByte:]
	remAfter := after[prefByte:]

	// Byte-level suffix trim aligned on line boundaries (0 allocs on identical suffix).
	remMin := min(len(remBefore), len(remAfter))
	sufByte := 0
	for sufByte < remMin && remBefore[len(remBefore)-1-sufByte] == remAfter[len(remAfter)-1-sufByte] {
		sufByte++
	}
	if sufByte > 0 && (sufByte < len(remBefore) || sufByte < len(remAfter)) {
		// Advance forward to include the newline boundary so we only trim complete trailing lines.
		for sufByte > 0 && remBefore[len(remBefore)-sufByte] != '\n' {
			sufByte--
		}
	}

	midBeforeStr := remBefore[:len(remBefore)-sufByte]
	midAfterStr := remAfter[:len(remAfter)-sufByte]
	if midBeforeStr == midAfterStr {
		return "", 0, 0, false
	}
	totalOld := 0
	if !origBeforeEmpty {
		totalOld = 1 + strings.Count(before, "\n")
	}
	totalNew := 0
	if !origAfterEmpty {
		totalNew = 1 + strings.Count(after, "\n")
	}
	sufLines := 0
	if sufByte > 0 {
		sufLines = 1 + strings.Count(remBefore[len(remBefore)-sufByte+1:], "\n")
	}
	midOldCount := totalOld - prefixLineCount - sufLines
	midNewCount := totalNew - prefixLineCount - sufLines

	// Strip only the newline separator owned by suffix when mid itself is non-empty.
	if sufByte > 0 {
		if midOldCount > 0 && strings.HasSuffix(midBeforeStr, "\n") {
			midBeforeStr = midBeforeStr[:len(midBeforeStr)-1]
		}
		if midNewCount > 0 && strings.HasSuffix(midAfterStr, "\n") {
			midAfterStr = midAfterStr[:len(midAfterStr)-1]
		}
	}

	// Build minimal context lines directly from raw prefix/suffix without splitting the entire file.
	prefixContext := trailingLines(before[:prefByte], contextLines)
	suffixContext := leadingLines(remBefore[len(remBefore)-sufByte:], contextLines)

	var oldSplit, newSplit []string
	if midOldCount > 0 {
		oldSplit = strings.Split(midBeforeStr, "\n")
	}
	if midNewCount > 0 {
		newSplit = strings.Split(midAfterStr, "\n")
	}
	oldLines := hashLines(oldSplit)
	newLines := hashLines(newSplit)

	midOps := diffHashed(oldLines, newLines)

	ops := make([]lineOp, 0, len(prefixContext)+len(midOps)+len(suffixContext))
	for _, line := range prefixContext {
		ops = append(ops, lineOp{kind: opEqual, text: line})
	}
	ops = append(ops, midOps...)
	for _, line := range suffixContext {
		ops = append(ops, lineOp{kind: opEqual, text: line})
	}

	for _, op := range ops {
		switch op.kind {
		case opInsert:
			added++
		case opDelete:
			removed++
		}
	}
	if added == 0 && removed == 0 {
		return "", 0, 0, false
	}

	// Adjust starting line numbers for the trimmed prefix lines not included in prefixContext.
	baseOldLine := 1 + prefixLineCount - len(prefixContext)
	baseNewLine := baseOldLine
	if baseOldLine < 1 {
		baseOldLine = 1
		baseNewLine = 1
	}

	type hunkRange struct{ start, end int }
	var hunks []hunkRange
	for i, op := range ops {
		if op.kind == opEqual {
			continue
		}
		s := max(0, i-contextLines)
		e := min(len(ops), i+contextLines+1)
		if len(hunks) > 0 && s <= hunks[len(hunks)-1].end {
			hunks[len(hunks)-1].end = e
		} else {
			hunks = append(hunks, hunkRange{start: s, end: e})
		}
	}

	var out strings.Builder
	fmt.Fprintf(&out, "--- %s\n+++ %s\n", fromLabel, toLabel)
	cursor := 0
	oldLine, newLine := baseOldLine, baseNewLine
	for _, h := range hunks {
		for cursor < h.start {
			switch ops[cursor].kind {
			case opEqual:
				oldLine++
				newLine++
			case opDelete:
				oldLine++
			case opInsert:
				newLine++
			}
			cursor++
		}
		oldStart, newStart := oldLine, newLine
		oldCount, newCount := 0, 0
		for i := h.start; i < h.end; i++ {
			switch ops[i].kind {
			case opEqual:
				oldCount++
				newCount++
			case opDelete:
				oldCount++
			case opInsert:
				newCount++
			}
		}
		fmt.Fprintf(&out, "@@ -%d,%d +%d,%d @@\n", oldStart, oldCount, newStart, newCount)
		for i := h.start; i < h.end; i++ {
			switch ops[i].kind {
			case opEqual:
				out.WriteByte(' ')
				oldLine++
				newLine++
			case opDelete:
				out.WriteByte('-')
				oldLine++
			case opInsert:
				out.WriteByte('+')
				newLine++
			}
			out.WriteString(ops[i].text)
			out.WriteByte('\n')
			if maxBytes > 0 && out.Len() >= maxBytes {
				return out.String(), added, removed, true
			}
		}
		cursor = h.end
	}
	return out.String(), added, removed, false
}

func trailingLines(prefix string, maxCount int) []string {
	if prefix == "" || maxCount <= 0 {
		return nil
	}
	prefix = strings.TrimSuffix(prefix, "\n")
	end := len(prefix)
	found := 0
	idx := end
	for idx > 0 {
		if prefix[idx-1] == '\n' {
			found++
			if found == maxCount {
				return strings.Split(prefix[idx:end], "\n")
			}
		}
		idx--
	}
	return strings.Split(prefix, "\n")
}

func leadingLines(suffix string, maxCount int) []string {
	if suffix == "" || maxCount <= 0 {
		return nil
	}
	suffix = strings.TrimPrefix(suffix, "\n")
	if suffix == "" {
		return nil
	}
	out := make([]string, 0, maxCount)
	start := 0
	for len(out) < maxCount && start <= len(suffix) {
		rel := strings.IndexByte(suffix[start:], '\n')
		if rel < 0 {
			out = append(out, suffix[start:])
			break
		}
		out = append(out, suffix[start:start+rel])
		start += rel + 1
	}
	return out
}

func hashLines(lines []string) []hashedLine {
	if len(lines) == 0 {
		return nil
	}
	out := make([]hashedLine, len(lines))
	for i, line := range lines {
		out[i] = hashedLine{
			hash: maphash.String(hashSeed, line),
			text: line,
		}
	}
	return out
}

func equalLine(a, b hashedLine) bool {
	return a.hash == b.hash && a.text == b.text
}

// diffHashed partitions large inputs with Histogram low-frequency anchors before
// falling back to linear-space Myers divide-and-conquer with pooled scratch vectors.
func diffHashed(a, b []hashedLine) []lineOp {
	ops := make([]lineOp, 0, len(a)+len(b))
	var recurse func(a, b []hashedLine)
	recurse = func(a, b []hashedLine) {
		for len(a) > 0 && len(b) > 0 && equalLine(a[0], b[0]) {
			ops = append(ops, lineOp{kind: opEqual, text: a[0].text})
			a = a[1:]
			b = b[1:]
		}
		suffix := 0
		for len(a)-suffix > 0 && len(b)-suffix > 0 && equalLine(a[len(a)-1-suffix], b[len(b)-1-suffix]) {
			suffix++
		}
		var tail []hashedLine
		if suffix > 0 {
			tail = a[len(a)-suffix:]
			a = a[:len(a)-suffix]
			b = b[:len(b)-suffix]
		}
		n, m := len(a), len(b)
		if n == 0 {
			for _, line := range b {
				ops = append(ops, lineOp{kind: opInsert, text: line.text})
			}
		} else if m == 0 {
			for _, line := range a {
				ops = append(ops, lineOp{kind: opDelete, text: line.text})
			}
		} else if n+m > 2048 {
			if ax, bx, matchLen, ok := findHistogramAnchor(a, b); ok {
				recurse(a[:ax], b[:bx])
				for i := range matchLen {
					ops = append(ops, lineOp{kind: opEqual, text: a[ax+i].text})
				}
				recurse(a[ax+matchLen:], b[bx+matchLen:])
			} else {
				myersStep(a, b, &ops, recurse)
			}
		} else {
			myersStep(a, b, &ops, recurse)
		}
		for _, line := range tail {
			ops = append(ops, lineOp{kind: opEqual, text: line.text})
		}
	}
	recurse(a, b)
	return ops
}

func findHistogramAnchor(a, b []hashedLine) (ax, bx, matchLen int, ok bool) {
	type occ struct {
		count int
		first int
	}
	countsA := make(map[uint64]occ, min(len(a), 65536))
	for i, line := range a {
		cur := countsA[line.hash]
		if cur.count == 0 {
			cur.first = i
		}
		cur.count++
		countsA[line.hash] = cur
	}
	bestFreq := 65
	bestLen := 0
	for j, line := range b {
		oa, exists := countsA[line.hash]
		if !exists || oa.count > bestFreq {
			continue
		}
		ia := oa.first
		if !equalLine(a[ia], line) {
			continue
		}
		// Expand maximal equal region around anchor (ia, j).
		sA, sB := ia, j
		for sA > 0 && sB > 0 && equalLine(a[sA-1], b[sB-1]) {
			sA--
			sB--
		}
		eA, eB := ia+1, j+1
		for eA < len(a) && eB < len(b) && equalLine(a[eA], b[eB]) {
			eA++
			eB++
		}
		span := eA - sA
		if oa.count < bestFreq || (oa.count == bestFreq && span > bestLen) {
			bestFreq = oa.count
			bestLen = span
			ax, bx, matchLen, ok = sA, sB, span, true
		}
	}
	return ax, bx, matchLen, ok
}

func myersStep(a, b []hashedLine, ops *[]lineOp, recurse func(a, b []hashedLine)) {
	xStart, yStart, xEnd, yEnd, ok := findMiddleSnake(a, b)
	if !ok {
		for _, line := range a {
			*ops = append(*ops, lineOp{kind: opDelete, text: line.text})
		}
		for _, line := range b {
			*ops = append(*ops, lineOp{kind: opInsert, text: line.text})
		}
		return
	}
	recurse(a[:xStart], b[:yStart])
	for i := xStart; i < xEnd; i++ {
		*ops = append(*ops, lineOp{kind: opEqual, text: a[i].text})
	}
	recurse(a[xEnd:], b[yEnd:])
}

func findMiddleSnake(a, b []hashedLine) (xStart, yStart, xEnd, yEnd int, ok bool) {
	n, m := len(a), len(b)
	maxD := min((n+m+1)/2+1, 4096)
	delta := n - m
	odd := delta&1 != 0
	offset := maxD
	size := 2*maxD + 3
	vfPtr, vf := borrowVec(size)
	defer returnVec(vfPtr)
	vbPtr, vb := borrowVec(size)
	defer returnVec(vbPtr)

	vf[offset+1] = 0
	vb[offset+1] = 0

	for d := 0; d <= maxD; d++ {
		for k := -d; k <= d; k += 2 {
			var x int
			if k == -d || (k != d && vf[offset+k-1] < vf[offset+k+1]) {
				x = vf[offset+k+1]
			} else {
				x = vf[offset+k-1] + 1
			}
			y := x - k
			sx, sy := x, y
			for x < n && y < m && equalLine(a[x], b[y]) {
				x++
				y++
			}
			vf[offset+k] = x
			if odd && k >= delta-(d-1) && k <= delta+(d-1) && x+vb[offset+delta-k] >= n {
				return sx, sy, x, y, true
			}
		}
		for k := -d; k <= d; k += 2 {
			var u int
			if k == -d || (k != d && vb[offset+k-1] < vb[offset+k+1]) {
				u = vb[offset+k+1]
			} else {
				u = vb[offset+k-1] + 1
			}
			v := u - k
			su, sv := u, v
			for u < n && v < m && equalLine(a[n-1-u], b[m-1-v]) {
				u++
				v++
			}
			vb[offset+k] = u
			if !odd && k >= delta-d && k <= delta+d && u+vf[offset+delta-k] >= n {
				return n - u, m - v, n - su, m - sv, true
			}
		}
	}
	return 0, 0, 0, 0, false
}
