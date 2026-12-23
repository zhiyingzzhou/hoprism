//go:build linux

package server

import (
	"io/fs"
	"syscall"
)

type panelFileStamp struct {
	dev      uint64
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
		dev:      uint64(st.Dev),
		ino:      uint64(st.Ino),
		size:     int64(st.Size),
		mtimSec:  int64(st.Mtim.Sec),
		mtimNsec: int64(st.Mtim.Nsec),
		ctimSec:  int64(st.Ctim.Sec),
		ctimNsec: int64(st.Ctim.Nsec),
	}, true
}
