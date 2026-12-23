package diff

import (
	"fmt"
	"strings"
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

// Unified computes a standard unified diff between before and after.
// It bounds memory for huge configs and truncates output at maxBytes when > 0.
func Unified(fromLabel, toLabel, before, after string, contextLines, maxBytes int) (diff string, added, removed int, truncated bool) {
	if before == after {
		return "", 0, 0, false
	}
	if contextLines < 0 {
		contextLines = 3
	}
	oldLines := splitLines(before)
	newLines := splitLines(after)

	// Trim identical prefix and suffix to keep DP small on typical YAML edits.
	prefix := 0
	for prefix < len(oldLines) && prefix < len(newLines) && oldLines[prefix] == newLines[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(oldLines)-prefix && suffix < len(newLines)-prefix &&
		oldLines[len(oldLines)-1-suffix] == newLines[len(newLines)-1-suffix] {
		suffix++
	}

	midOld := oldLines[prefix : len(oldLines)-suffix]
	midNew := newLines[prefix : len(newLines)-suffix]

	midOps := myersOps(midOld, midNew)

	ops := make([]lineOp, 0, prefix+len(midOps)+suffix)
	for i := 0; i < prefix; i++ {
		ops = append(ops, lineOp{kind: opEqual, text: oldLines[i]})
	}
	ops = append(ops, midOps...)
	for i := 0; i < suffix; i++ {
		ops = append(ops, lineOp{kind: opEqual, text: oldLines[len(oldLines)-suffix+i]})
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

	// Build hunks with contextLines.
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
	oldLine, newLine := 1, 1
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

func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.TrimSuffix(s, "\n")
	return strings.Split(s, "\n")
}

// myersOps computes a shortest edit script using linear-space Hirschberg/Myers divide-and-conquer.
func myersOps(a, b []string) []lineOp {
	ops := make([]lineOp, 0, len(a)+len(b))
	var recurse func(a, b []string)
	recurse = func(a, b []string) {
		for len(a) > 0 && len(b) > 0 && a[0] == b[0] {
			ops = append(ops, lineOp{kind: opEqual, text: a[0]})
			a = a[1:]
			b = b[1:]
		}
		suffix := 0
		for len(a)-suffix > 0 && len(b)-suffix > 0 && a[len(a)-1-suffix] == b[len(b)-1-suffix] {
			suffix++
		}
		var tail []string
		if suffix > 0 {
			tail = a[len(a)-suffix:]
			a = a[:len(a)-suffix]
			b = b[:len(b)-suffix]
		}
		n, m := len(a), len(b)
		if n == 0 {
			for _, line := range b {
				ops = append(ops, lineOp{kind: opInsert, text: line})
			}
		} else if m == 0 {
			for _, line := range a {
				ops = append(ops, lineOp{kind: opDelete, text: line})
			}
		} else {
			xStart, yStart, xEnd, yEnd, ok := findMiddleSnake(a, b)
			if !ok {
				for _, line := range a {
					ops = append(ops, lineOp{kind: opDelete, text: line})
				}
				for _, line := range b {
					ops = append(ops, lineOp{kind: opInsert, text: line})
				}
			} else {
				recurse(a[:xStart], b[:yStart])
				for i := xStart; i < xEnd; i++ {
					ops = append(ops, lineOp{kind: opEqual, text: a[i]})
				}
				recurse(a[xEnd:], b[yEnd:])
			}
		}
		for _, line := range tail {
			ops = append(ops, lineOp{kind: opEqual, text: line})
		}
	}
	recurse(a, b)
	return ops
}

func findMiddleSnake(a, b []string) (xStart, yStart, xEnd, yEnd int, ok bool) {
	n, m := len(a), len(b)
	maxD := min((n+m+1)/2+1, 4096)
	delta := n - m
	odd := delta&1 != 0
	offset := maxD
	vf := make([]int, 2*maxD+3)
	vb := make([]int, 2*maxD+3)
	for i := range vf {
		vf[i] = -1
		vb[i] = -1
	}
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
			for x < n && y < m && a[x] == b[y] {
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
			for u < n && v < m && a[n-1-u] == b[m-1-v] {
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
