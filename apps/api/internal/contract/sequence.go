package contract

import "encoding/json"

// MarshalJSON keeps all three lists present for partial imports and older drafts.
func (s Sequence) MarshalJSON() ([]byte, error) {
	if s.Prepend == nil {
		s.Prepend = []any{}
	}
	if s.Append == nil {
		s.Append = []any{}
	}
	if s.Delete == nil {
		s.Delete = []string{}
	}
	type sequence Sequence
	return json.Marshal(sequence(s))
}
