package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/attson/atterm/internal/termius"
)

func TestTermiusSameNameNeedsDecisionBeforeWriting(t *testing.T) {
	a := newHostsTestApp(t)
	old := testKeyPEM(t)
	saved, err := a.AddSSHKey("box", old, "")
	if err != nil {
		t.Fatal(err)
	}
	incoming := testKeyPEM(t)
	preview := a.stageTermiusImport(&termius.Data{
		Hosts: []termius.Host{{ID: "h", Name: "server", Address: "server", Username: "user", Port: "22", KeyID: "key"}},
		Keys:  []termius.Key{{ID: "key", Name: "box", PrivateKey: incoming}}})
	report, err := a.ImportTermius(preview.Token, []string{"h"}, nil, nil)
	if err != nil || len(a.ListSSHKeys()) != 1 || len(a.ListSSHHosts()) != 0 {
		t.Fatalf("expected pending conflict without writes: %+v %v", report, err)
	}
	data, _ := json.Marshal(report)
	if !strings.Contains(string(data), saved.ID) || !strings.Contains(string(data), "SHA256:") || strings.Contains(string(data), "PRIVATE KEY") {
		t.Fatal("expected public fingerprints and target ID only")
	}
}

func TestTermiusResolveKeyConflicts(t *testing.T) {
	a := newHostsTestApp(t)
	old1, old2 := testKeyPEM(t), testKeyPEM(t)
	first, _ := a.AddSSHKey("box", old1, "")
	second, _ := a.AddSSHKey("box", old2, "")
	cfg := a.cfgStore.Get()
	cfg.SSHHosts = []SSHHost{{ID: "old", Host: "original", AuthKind: "key", KeyID: second.ID}}
	if err := a.cfgStore.Set(cfg); err != nil {
		t.Fatal(err)
	}
	incoming := testKeyPEM(t)
	p := a.stageTermiusImport(&termius.Data{
		Keys:  []termius.Key{{ID: "1", Name: "box", PrivateKey: incoming}, {ID: "2", Name: "box", PrivateKey: testKeyPEM(t)}},
		Hosts: []termius.Host{{ID: "h", Name: "new", Address: "new", Port: "22", Username: "u", KeyID: "1"}}})
	r, err := a.ImportTermius(p.Token, []string{"h"}, []string{"2"}, nil)
	if err != nil || len(r.Conflicts) != 2 || len(r.Conflicts[0].Targets) != 2 || r.Conflicts[0].Targets[1].Hosts[0] != "original" {
		t.Fatalf("missing conflicts: %+v %v", r, err)
	}
	choices := []TermiusKeyChoice{{SourceID: "1", Action: "replace", TargetID: second.ID}, {SourceID: "2", Action: "replace", TargetID: second.ID}}
	if _, err := a.ResolveTermiusImport(p.Token, r.ReviewID, choices); err == nil {
		t.Fatal("accepted two writes to one key")
	}
	choices[1] = TermiusKeyChoice{SourceID: "2", Action: "keep"}
	choices[0].TargetID = "unrelated"
	if _, err := a.ResolveTermiusImport(p.Token, r.ReviewID, choices); err == nil {
		t.Fatal("accepted forged target")
	}
	choices[0].TargetID = second.ID
	report, err := a.ResolveTermiusImport(p.Token, r.ReviewID, choices)
	if err != nil || report.Keys != 2 || len(a.ListSSHKeys()) != 3 {
		t.Fatalf("wrong import: %+v %v", report, err)
	}
	one, _ := a.RevealSSHKey(first.ID)
	two, _ := a.RevealSSHKey(second.ID)
	if one.PrivateKey != old1 || two.PrivateKey != incoming || len(a.ListSSHHosts()) != 2 {
		t.Fatal("incorrect replacement")
	}
	for _, h := range a.ListSSHHosts() {
		if h.KeyID != second.ID {
			t.Fatal("incorrect host binding")
		}
	}
	if _, err := a.ResolveTermiusImport(p.Token, r.ReviewID, choices); err == nil {
		t.Fatal("replayed confirmation")
	}
}

func TestTermiusSkipJumpKeyOmitsDownstreamHostsAndTheirImplicitKeys(t *testing.T) {
	a := newHostsTestApp(t)
	if _, err := a.AddSSHKey("gateway", testKeyPEM(t), ""); err != nil {
		t.Fatal(err)
	}
	p := a.stageTermiusImport(&termius.Data{
		Keys: []termius.Key{{ID: "proxy", Name: "gateway", PrivateKey: testKeyPEM(t)}, {ID: "unused", Name: "db", PrivateKey: testKeyPEM(t)}},
		Hosts: []termius.Host{
			{ID: "jump", Name: "hop", Address: "hop", Username: "u", Port: "22", KeyID: "proxy"},
			{ID: "db", Name: "database", Address: "db", Username: "u", Port: "22", JumpIDs: []string{"jump"}, KeyID: "unused"},
			{ID: "ok", Name: "other", Address: "ok", Username: "u", Port: "22"},
		}})
	r, err := a.ImportTermius(p.Token, []string{"db", "ok"}, nil, nil)
	if err != nil || len(r.Conflicts) != 1 || strings.Join(r.Conflicts[0].SkipHosts, ",") != "hop,database" {
		t.Fatalf("missing dependency warning: %+v %v", r, err)
	}
	result, err := a.ResolveTermiusImport(p.Token, r.ReviewID, []TermiusKeyChoice{{SourceID: "proxy", Action: "skip"}})
	if err != nil || result.Skipped != 2 || len(a.ListSSHHosts()) != 1 || a.ListSSHHosts()[0].Alias != "other" || len(a.ListSSHKeys()) != 1 {
		t.Fatalf("unexpected dependencies: %+v %v", result, err)
	}
}

func TestTermiusKeyFingerprintWinsAndMissingIsNotMismatch(t *testing.T) {
	a := newHostsTestApp(t)
	pem := testKeyPEM(t)
	if _, err := a.AddSSHKey("other name", pem, ""); err != nil {
		t.Fatal(err)
	}
	saved, err := a.AddSSHKey("box", testKeyPEM(t), "")
	if err != nil {
		t.Fatal(err)
	}
	p := a.stageTermiusImport(&termius.Data{Keys: []termius.Key{{ID: "one", Name: "box", PrivateKey: pem}}})
	r, err := a.ImportTermius(p.Token, nil, []string{"one"}, nil)
	if err != nil || len(r.Conflicts) > 0 || r.Keys != 0 {
		t.Fatal("fingerprint should win over name")
	}
	if err := sshKeySecretSlot(saved.ID).Clear(); err != nil {
		t.Fatal(err)
	}
	p = a.stageTermiusImport(&termius.Data{Keys: []termius.Key{{ID: "two", Name: "box", PrivateKey: testKeyPEM(t)}}})
	r, err = a.ImportTermius(p.Token, nil, []string{"two"}, nil)
	if err != nil || r.Keys != 1 || len(r.Conflicts) > 0 || a.SSHKeyStatuses()[saved.ID] != "missing" {
		t.Fatal("missing key treated as conflict or overwritten")
	}
}

func TestTermiusKeyReplacementRollbackAndStaleReview(t *testing.T) {
	a := newHostsTestApp(t)
	original := testKeyPEM(t)
	key, err := a.AddSSHKey("box", original, "")
	if err != nil {
		t.Fatal(err)
	}
	p := a.stageTermiusImport(&termius.Data{Keys: []termius.Key{{ID: "one", Name: "box", PrivateKey: testKeyPEM(t)}}})
	r, err := a.ImportTermius(p.Token, nil, []string{"one"}, nil)
	if err != nil || r.ReviewID == "" {
		t.Fatal("missing review", err)
	}
	choices := []TermiusKeyChoice{{SourceID: "one", Action: "replace", TargetID: key.ID}}
	// Isolated test config: a directory at the destination forces rename to fail.
	if err := os.Remove(configPath()); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(configPath(), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ResolveTermiusImport(p.Token, r.ReviewID, choices); err == nil {
		t.Fatal("write unexpectedly succeeded")
	}
	got, err := a.RevealSSHKey(key.ID)
	if err != nil || got.PrivateKey != original {
		t.Fatal("original key lost")
	}
	if err := os.Remove(configPath()); err != nil {
		t.Fatal(err)
	}
	changed := testKeyPEM(t)
	if err := a.UpdateSSHKey(key.ID, "box", changed, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ResolveTermiusImport(p.Token, r.ReviewID, choices); err != errTermiusReviewChanged {
		t.Fatalf("stale selection: %v", err)
	}
	got, _ = a.RevealSSHKey(key.ID)
	if got.PrivateKey != changed {
		t.Fatal("overwrote a changed key")
	}
}

func TestTermiusKeyReviewRejectsChangedBindingWithSameAlias(t *testing.T) {
	a := newHostsTestApp(t)
	k, err := a.AddSSHKey("box", testKeyPEM(t), "")
	if err != nil {
		t.Fatal(err)
	}
	cfg := a.cfgStore.Get()
	cfg.SSHHosts = []SSHHost{{ID: "old", Alias: "prod", Host: "first", AuthKind: "key", KeyID: k.ID}}
	if err := a.cfgStore.Set(cfg); err != nil {
		t.Fatal(err)
	}
	p := a.stageTermiusImport(&termius.Data{Keys: []termius.Key{{ID: "one", Name: "box", PrivateKey: testKeyPEM(t)}}})
	r, err := a.ImportTermius(p.Token, nil, []string{"one"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	cfg = a.cfgStore.Get()
	cfg.SSHHosts[0].Host = "other"
	if err := a.cfgStore.Set(cfg); err != nil {
		t.Fatal(err)
	}
	_, err = a.ResolveTermiusImport(p.Token, r.ReviewID, []TermiusKeyChoice{{SourceID: "one", Action: "replace", TargetID: k.ID}})
	if err != errTermiusReviewChanged {
		t.Fatal("stale host binding accepted")
	}
}

func TestTermiusCannotReplaceKeyReusedInSameImport(t *testing.T) {
	a := newHostsTestApp(t)
	original := testKeyPEM(t)
	saved, err := a.AddSSHKey("box", original, "")
	if err != nil {
		t.Fatal(err)
	}
	p := a.stageTermiusImport(&termius.Data{Keys: []termius.Key{
		{ID: "new", Name: "box", PrivateKey: testKeyPEM(t)},
		{ID: "reused", Name: "other", PrivateKey: original},
	}})
	r, err := a.ImportTermius(p.Token, nil, []string{"new", "reused"}, nil)
	if err != nil || len(r.Conflicts) != 1 || len(r.Conflicts[0].Targets) != 1 || !r.Conflicts[0].Targets[0].Reused {
		t.Fatal("missing reused target warning", err)
	}
	choices := []TermiusKeyChoice{{SourceID: "new", Action: "replace", TargetID: saved.ID}}
	if _, err := a.ResolveTermiusImport(p.Token, r.ReviewID, choices); err == nil {
		t.Fatal("reused target overwritten")
	}
	a.CancelTermiusImport(p.Token)
	if _, err := a.ResolveTermiusImport(p.Token, r.ReviewID, []TermiusKeyChoice{{SourceID: "new", Action: "keep"}}); err == nil {
		t.Fatal("canceled review committed")
	}
	got, err := a.RevealSSHKey(saved.ID)
	if err != nil || got.PrivateKey != original || len(a.ListSSHKeys()) != 1 {
		t.Fatal("changed existing key after cancel")
	}
}
