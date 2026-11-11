package store

import "errors"

var ErrInvalidTaskKind = errors.New("任务类型只能为image或video，全部任务请省略类型参数")

func ValidateTaskKindFilter(kind string) error {
	switch kind {
	case "", "image", "video":
		return nil
	default:
		return ErrInvalidTaskKind
	}
}
