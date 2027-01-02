package supervise

import "context"

// MemberResult is one member's outcome in a group action
type MemberResult struct {
	Key   string `json:"key"`
	Ready bool   `json:"ready"`
	Error string `json:"error,omitempty"`
}

// StartGroup starts members in order, each waiting for ready before the next; a member that fails is reported and the rest still start
func (s *Supervisor) StartGroup(ctx context.Context, members []string) []MemberResult {
	out := make([]MemberResult, 0, len(members))
	for _, m := range members {
		r, err := s.Start(ctx, m)
		mr := MemberResult{Key: m, Ready: r.Ready}
		if err != nil {
			mr.Error = err.Error()
		}
		out = append(out, mr)
	}
	return out
}

// StopGroup stops members in reverse order
func (s *Supervisor) StopGroup(ctx context.Context, members []string) []MemberResult {
	out := make([]MemberResult, 0, len(members))
	for i := len(members) - 1; i >= 0; i-- {
		mr := MemberResult{Key: members[i]}
		if err := s.Stop(ctx, members[i]); err != nil {
			mr.Error = err.Error()
		}
		out = append(out, mr)
	}
	return out
}
