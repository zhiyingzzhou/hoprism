//go:build !linux && !darwin

package server

import "io/fs"

type panelFileStamp struct{}

func panelStamp(fs.FileInfo) (panelFileStamp, bool) {
	return panelFileStamp{}, false
}
