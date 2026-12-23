package stream

import (
	"encoding/json"
	"strconv"
	"strings"
)

func summarizeConnectionsFrame(raw []byte) []byte {
	if !json.Valid(raw) {
		return nil
	}
	uploadTotal, downloadTotal, connCount, ok := scanConnectionsSummary(raw)
	if !ok {
		return nil
	}
	out := make([]byte, 0, 96)
	out = append(out, `{"uploadTotal":`...)
	out = strconv.AppendInt(out, uploadTotal, 10)
	out = append(out, `,"downloadTotal":`...)
	out = strconv.AppendInt(out, downloadTotal, 10)
	out = append(out, `,"connectionCount":`...)
	out = strconv.AppendInt(out, int64(connCount), 10)
	out = append(out, '}')
	return out
}

func asciiEqualFold(b []byte, target string) bool {
	if len(b) != len(target) {
		return false
	}
	for i := range len(b) {
		a := b[i]
		c := target[i]
		if a == c {
			continue
		}
		if a >= 'A' && a <= 'Z' {
			a += 'a' - 'A'
		}
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		if a != c {
			return false
		}
	}
	return true
}

func matchSummaryFieldFold(key string) uint8 {
	switch {
	case strings.EqualFold(key, "uploadTotal"):
		return 1
	case strings.EqualFold(key, "downloadTotal"):
		return 2
	case strings.EqualFold(key, "connections"):
		return 3
	default:
		return 0
	}
}

// scanConnectionsSummary extracts uploadTotal, downloadTotal, and connections array length
// from a valid JSON object matching encoding/json field semantics without per-connection heap slices.
func scanConnectionsSummary(raw []byte) (uploadTotal, downloadTotal int64, connectionCount int, ok bool) {
	pos := skipJSONWS(raw, 0)
	if pos >= len(raw) || raw[pos] != '{' {
		return 0, 0, 0, false
	}
	pos = skipJSONWS(raw, pos+1)
	if pos < len(raw) && raw[pos] == '}' {
		return 0, 0, 0, true
	}
	for pos < len(raw) {
		keyStart, keyEnd, hasEscape, hasNonASCII, nextPos, keyOK := scanJSONStringBounds(raw, pos)
		if !keyOK {
			return 0, 0, 0, false
		}
		var fieldKind uint8 // 1=uploadTotal, 2=downloadTotal, 3=connections
		if hasEscape {
			var decodedKey string
			if json.Unmarshal(raw[pos:nextPos], &decodedKey) != nil {
				return 0, 0, 0, false
			}
			fieldKind = matchSummaryFieldFold(decodedKey)
		} else {
			keyBytes := raw[keyStart:keyEnd]
			switch string(keyBytes) {
			case "uploadTotal":
				fieldKind = 1
			case "downloadTotal":
				fieldKind = 2
			case "connections":
				fieldKind = 3
			default:
				if hasNonASCII {
					fieldKind = matchSummaryFieldFold(string(keyBytes))
				} else {
					switch {
					case asciiEqualFold(keyBytes, "uploadTotal"):
						fieldKind = 1
					case asciiEqualFold(keyBytes, "downloadTotal"):
						fieldKind = 2
					case asciiEqualFold(keyBytes, "connections"):
						fieldKind = 3
					}
				}
			}
		}

		pos = skipJSONWS(raw, nextPos)
		if pos >= len(raw) || raw[pos] != ':' {
			return 0, 0, 0, false
		}
		pos = skipJSONWS(raw, pos+1)
		if pos >= len(raw) {
			return 0, 0, 0, false
		}

		switch fieldKind {
		case 1:
			v, isNull, after, vOK := parseJSONInt64OrNull(raw, pos)
			if !vOK {
				return 0, 0, 0, false
			}
			if !isNull {
				uploadTotal = v
			}
			pos = after
		case 2:
			v, isNull, after, vOK := parseJSONInt64OrNull(raw, pos)
			if !vOK {
				return 0, 0, 0, false
			}
			if !isNull {
				downloadTotal = v
			}
			pos = after
		case 3:
			var count int
			switch raw[pos] {
			case 'n':
				if pos+4 > len(raw) || string(raw[pos:pos+4]) != "null" {
					return 0, 0, 0, false
				}
				count = 0
				pos += 4
			case '[':
				c, after, cOK := countJSONArrayElements(raw, pos)
				if !cOK {
					return 0, 0, 0, false
				}
				count = c
				pos = after
			default:
				return 0, 0, 0, false
			}
			connectionCount = count
		default:
			after, vOK := skipJSONValue(raw, pos)
			if !vOK {
				return 0, 0, 0, false
			}
			pos = after
		}

		pos = skipJSONWS(raw, pos)
		if pos >= len(raw) {
			return 0, 0, 0, false
		}
		if raw[pos] == '}' {
			return uploadTotal, downloadTotal, connectionCount, true
		}
		if raw[pos] != ',' {
			return 0, 0, 0, false
		}
		pos = skipJSONWS(raw, pos+1)
	}
	return 0, 0, 0, false
}

func skipJSONWS(b []byte, pos int) int {
	for pos < len(b) {
		switch b[pos] {
		case ' ', '\t', '\r', '\n':
			pos++
		default:
			return pos
		}
	}
	return pos
}

func scanJSONStringBounds(b []byte, pos int) (start, end int, hasEscape, hasNonASCII bool, nextPos int, ok bool) {
	if pos >= len(b) || b[pos] != '"' {
		return 0, 0, false, false, pos, false
	}
	pos++
	start = pos
	for pos < len(b) {
		c := b[pos]
		if c == '"' {
			return start, pos, hasEscape, hasNonASCII, pos + 1, true
		}
		if c == '\\' {
			hasEscape = true
			pos += 2
			continue
		}
		if c >= 0x80 {
			hasNonASCII = true
		}
		pos++
	}
	return 0, 0, false, false, pos, false
}

func parseJSONInt64OrNull(b []byte, pos int) (val int64, isNull bool, after int, ok bool) {
	if pos+4 <= len(b) && string(b[pos:pos+4]) == "null" {
		if pos+4 == len(b) || isJSONDelimiter(b[pos+4]) {
			return 0, true, pos + 4, true
		}
		return 0, false, pos, false
	}
	end := pos
	if end < len(b) && b[end] == '-' {
		end++
	}
	digits := 0
	for end < len(b) && b[end] >= '0' && b[end] <= '9' {
		end++
		digits++
	}
	if digits == 0 || (end < len(b) && !isJSONDelimiter(b[end])) {
		return 0, false, pos, false
	}
	v, err := strconv.ParseInt(string(b[pos:end]), 10, 64)
	if err != nil {
		return 0, false, pos, false
	}
	return v, false, end, true
}

func isJSONDelimiter(c byte) bool {
	switch c {
	case ',', '}', ']', ' ', '\t', '\r', '\n':
		return true
	default:
		return false
	}
}

func countJSONArrayElements(b []byte, pos int) (int, int, bool) {
	if pos >= len(b) || b[pos] != '[' {
		return 0, pos, false
	}
	pos = skipJSONWS(b, pos+1)
	if pos < len(b) && b[pos] == ']' {
		return 0, pos + 1, true
	}
	count := 0
	for pos < len(b) {
		after, ok := skipJSONValue(b, pos)
		if !ok {
			return 0, pos, false
		}
		count++
		pos = skipJSONWS(b, after)
		if pos >= len(b) {
			return 0, pos, false
		}
		if b[pos] == ']' {
			return count, pos + 1, true
		}
		if b[pos] != ',' {
			return 0, pos, false
		}
		pos = skipJSONWS(b, pos+1)
	}
	return 0, pos, false
}

func skipJSONValue(b []byte, pos int) (int, bool) {
	if pos >= len(b) {
		return pos, false
	}
	switch b[pos] {
	case '"':
		_, _, _, _, nextPos, ok := scanJSONStringBounds(b, pos)
		return nextPos, ok
	case '{', '[':
		depth := 0
		for pos < len(b) {
			switch b[pos] {
			case '"':
				_, _, _, _, nextPos, ok := scanJSONStringBounds(b, pos)
				if !ok {
					return pos, false
				}
				pos = nextPos
			case '{', '[':
				depth++
				pos++
			case '}', ']':
				depth--
				pos++
				if depth == 0 {
					return pos, true
				}
			default:
				pos++
			}
		}
		return pos, false
	default:
		for pos < len(b) {
			if isJSONDelimiter(b[pos]) {
				return pos, true
			}
			pos++
		}
		return pos, true
	}
}
