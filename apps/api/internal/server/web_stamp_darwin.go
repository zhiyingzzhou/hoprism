//go:build darwin

package server

import (
	"io/fs"
	"syscall"
)

type panelFileStamp struct {
	dev      int32
	ino      uint64
	size     int64
	mtimSec  int64
	mtimNsec int64
	ctimSec  int64
	ctimNsec int64
}

func panelStamp(info fs.FileInfo) (panelFileStamp, bool) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st == nil {
		return panelFileStamp{}, false
	}
	return panelFileStamp{
		dev:      st.Dev,
		ino:      uint64(st.Ino),
		size:     int64(st.Size),
		mtimSec:  int64(st.Mtimespec.Sec),
		mtimNsec: int64(st.Mtimespec.Nsec),
		ctimSec:  int64(st.Ctimespec.Sec),
		ctimNsec: int64(st.Ctimespec.Nsec),
	}, true
}
