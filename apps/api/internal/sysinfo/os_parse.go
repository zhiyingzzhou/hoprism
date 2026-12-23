package sysinfo

import (
	"encoding/xml"
	"strings"
)

func parseDarwinSystemVersionPlist(raw string) string {
	decoder := xml.NewDecoder(strings.NewReader(raw))
	var currentKey string
	var productName, productVersion string
	for {
		tok, err := decoder.Token()
		if err != nil {
			break
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		switch se.Name.Local {
		case "key":
			var key string
			if decoder.DecodeElement(&key, &se) == nil {
				currentKey = strings.TrimSpace(key)
			}
		case "string":
			var val string
			if decoder.DecodeElement(&val, &se) == nil {
				val = strings.TrimSpace(val)
				switch currentKey {
				case "ProductName":
					productName = val
				case "ProductVersion":
					productVersion = val
				}
			}
			currentKey = ""
		default:
			if se.Name.Local != "plist" && se.Name.Local != "dict" {
				currentKey = ""
			}
		}
	}
	if productName != "" && productVersion != "" {
		return "Darwin " + productName + " " + productVersion
	}
	if productVersion != "" {
		return "Darwin macOS " + productVersion
	}
	return "Darwin"
}

func parseLinuxOSRelease(raw string) string {
	var prettyName, name, versionID string
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		val := trimOSReleaseValue(v)
		switch strings.TrimSpace(k) {
		case "PRETTY_NAME":
			prettyName = val
		case "NAME":
			name = val
		case "VERSION_ID":
			versionID = val
		}
	}
	label := prettyName
	if label == "" {
		if name != "" && versionID != "" {
			label = name + " " + versionID
		} else {
			label = name
		}
	}
	if label == "" {
		return "Linux"
	}
	if strings.Contains(strings.ToLower(label), "linux") {
		return label
	}
	return "Linux " + label
}

func trimOSReleaseValue(raw string) string {
	val := strings.TrimSpace(raw)
	if len(val) >= 2 {
		if (val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'') {
			val = val[1 : len(val)-1]
		}
	}
	return strings.TrimSpace(val)
}
