package server

import (
	"strings"
	"testing"
	"time"
)

func TestAutoBackupIntervalsAndRetention(test *testing.T) {
	dashboard := isolatedApp(test, "http://127.0.0.1:1")
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	count := func(want int) {
		test.Helper()
		var got int
		items, err := dashboard.snapshots()
		for _, item := range items {
			if strings.HasPrefix(item.Id, "auto-") {
				got++
			}
		}
		if err != nil || got != want {
			test.Fatalf("auto backups %d, want %d: %v", got, want, err)
		}
	}
	tick := func(at time.Time, change bool) {
		test.Helper()
		if err := dashboard.autoBackup(at, change); err != nil {
			test.Fatal(err)
		}
	}
	prefs := func(raw string) {
		test.Helper()
		if _, err := dashboard.db.Exec(`INSERT OR REPLACE INTO user_preferences(user_id, value) VALUES(?, ?)`, testAdminID, raw); err != nil {
			test.Fatal(err)
		}
	}
	tick(now, false)
	count(0)
	tick(now, true)
	count(1)
	tick(now.Add(time.Second), true)
	count(1)
	prefs(`{"enable_auto_backup_schedule":true,"auto_backup_interval_hours":2,"auto_backup_on_change":false}`)
	tick(now.Add(time.Hour), true)
	tick(now.Add(time.Hour), false)
	count(1)
	tick(now.Add(2*time.Hour), false)
	count(2)
	manual, err := dashboard.saveSnapshot(test.Context(), nil, now, false)
	if err != nil {
		test.Fatal(err)
	}
	for index := 2; index <= 26; index++ {
		tick(now.Add(time.Duration(index)*2*time.Hour), false)
	}
	count(20)
	file, err := dashboard.openSnapshot(manual.Id)
	if err != nil {
		test.Fatal("manual backup must be retained", err)
	}
	defer file.Close()
	var countInLiveDatabase int
	if err = dashboard.db.QueryRow(`SELECT COUNT(*) FROM backups`).Scan(&countInLiveDatabase); err != nil || countInLiveDatabase != 0 {
		test.Fatal("installation snapshots must not be stored in the live database")
	}
}
