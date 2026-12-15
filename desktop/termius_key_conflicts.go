package main

import (
	"errors"
	"net"

	"github.com/attson/atterm/internal/termius"
)

// Only public identifiers and binding labels cross the Wails boundary.
type TermiusKeyTarget struct {
	ID          string   `json:"id"`
	KeyType     string   `json:"key_type"`
	Fingerprint string   `json:"fingerprint"`
	Hosts       []string `json:"hosts"`
	Reused      bool     `json:"reused"`
}

type TermiusKeyConflict struct {
	SourceID    string             `json:"source_id"`
	Name        string             `json:"name"`
	KeyType     string             `json:"key_type"`
	Fingerprint string             `json:"fingerprint"`
	Targets     []TermiusKeyTarget `json:"targets"`
	SkipHosts   []string           `json:"skip_hosts"`
}

type termiusReview struct {
	id                    string
	hosts, keys, snippets []string
	conflicts             []TermiusKeyConflict
}

type termiusKeyPlan struct {
	skip        map[string]bool
	replace     map[string]TermiusKeyTarget
	fingerprint map[string]string // source ID -> public fingerprint
	existing    map[string]string // fingerprint -> saved ID
	conflicts   []TermiusKeyConflict
}

// An alias alone can describe several distinct hosts. Include the endpoint
// both for the user and for the re-check before committing an overwrite.
func termiusBindingLabel(h SSHHost) string {
	address := h.Host
	if h.Port != "" && h.Port != "22" {
		address = net.JoinHostPort(address, h.Port)
	}
	if h.User != "" {
		address = h.User + "@" + address
	}
	if h.Alias != "" && h.Alias != address {
		return h.Alias + " (" + address + ")"
	}
	return address
}

func termiusKeyName(k termius.Key) string {
	if k.Name == "" {
		return "Termius"
	}
	return k.Name
}

// additions is in dependency order, so an omitted jump host also excludes
// its dependants. Existing hosts never need a new source key.
func (p termiusKeyPlan) skippedHosts(additions []termius.Host, skip map[string]bool) map[string]bool {
	blocked := map[string]bool{}
	for _, h := range additions {
		if skip[p.fingerprint[h.KeyID]] {
			blocked[h.ID] = true
		}
		for _, jump := range h.JumpIDs {
			if blocked[jump] {
				blocked[h.ID] = true
			}
		}
	}
	return blocked
}

func planTermiusKeys(cfg appConfig, sources []termius.Key, selected map[string]bool, additions []termius.Host) (termiusKeyPlan, error) {
	p := termiusKeyPlan{skip: map[string]bool{}, replace: map[string]TermiusKeyTarget{}, fingerprint: map[string]string{}, existing: map[string]string{}}
	if len(selected) == 0 {
		return p, nil
	}
	wanted := map[string]bool{}
	for _, k := range sources {
		if !selected[k.ID] {
			continue
		}
		fp, err := termiusKeyFingerprint(k)
		if err != nil {
			return p, err
		}
		p.fingerprint[k.ID] = fp
		wanted[fp] = true
	}
	byName := map[string][]TermiusKeyTarget{}
	bindings := map[string][]string{}
	for _, h := range cfg.SSHHosts {
		if h.KeyID != "" && h.AuthKind == "key" {
			bindings[h.KeyID] = append(bindings[h.KeyID], termiusBindingLabel(h))
		}
	}
	for _, k := range cfg.SSHKeys {
		sec, err := sshKeySecretSlot(k.ID).Load()
		if err != nil {
			return p, errors.New("termius_keychain_failed")
		}
		// An absent or unparseable key is not evidence of a mismatch.
		fp, err := termiusKeyFingerprint(termius.Key{PrivateKey: sec.PrivateKey, Passphrase: sec.Passphrase})
		if err != nil {
			continue
		}
		p.existing[fp] = k.ID
		byName[k.Name] = append(byName[k.Name], TermiusKeyTarget{ID: k.ID, KeyType: k.KeyType, Fingerprint: fp, Hosts: bindings[k.ID], Reused: wanted[fp]})
	}
	// Match across the entire vault before checking names. Show at most
	// one decision per distinct incoming public key, in source order.
	seen := map[string]bool{}
	for _, k := range sources {
		fp := p.fingerprint[k.ID]
		name := termiusKeyName(k)
		if fp == "" || p.existing[fp] != "" || seen[fp] || len(byName[name]) == 0 {
			continue
		}
		seen[fp] = true
		kind, err := parseKeyType(k.PrivateKey, k.Passphrase)
		if err != nil {
			return p, errors.New("termius_invalid_key")
		}
		conflict := TermiusKeyConflict{SourceID: k.ID, Name: name, KeyType: kind, Fingerprint: fp, Targets: byName[name]}
		blocked := p.skippedHosts(additions, map[string]bool{fp: true})
		for _, h := range additions {
			if blocked[h.ID] {
				label := h.Name
				if label == "" {
					label = h.Address
				}
				conflict.SkipHosts = append(conflict.SkipHosts, label)
			}
		}
		p.conflicts = append(p.conflicts, conflict)
	}
	return p, nil
}

// TermiusKeyChoice refers to one row in the reviewed list, in display order.
type TermiusKeyChoice struct {
	SourceID string `json:"source_id"`
	Action   string `json:"action"`
	TargetID string `json:"target_id,omitempty"`
}

var errTermiusReviewChanged = errors.New("termius_review_changed")

// ResolveTermiusImport uses the selection retained on the desktop. Never
// accept a replacement target outside the specific conflicts shown to the user.
func (a *App) ResolveTermiusImport(token, reviewID string, choices []TermiusKeyChoice) (TermiusImportReport, error) {
	state := a.termiusImport.Load()
	if state == nil || state.token != token || state.review == nil || state.review.id != reviewID {
		return TermiusImportReport{}, errTermiusReviewChanged
	}
	r := state.review
	return a.importTermius(token, r.hosts, r.keys, r.snippets, r, choices)
}

func (p *termiusKeyPlan) resolve(choices []TermiusKeyChoice) error {
	if len(choices) != len(p.conflicts) {
		return errTermiusReviewChanged
	}
	used := map[string]bool{}
	for i, c := range p.conflicts {
		choice := choices[i]
		if choice.SourceID != c.SourceID {
			return errTermiusReviewChanged
		}
		switch choice.Action {
		case "keep", "skip":
			if choice.TargetID != "" {
				return errTermiusReviewChanged
			}
			if choice.Action == "skip" {
				p.skip[c.Fingerprint] = true
			}
		case "replace":
			id := choice.TargetID
			if id == "" || used[id] {
				return errTermiusReviewChanged
			}
			for _, target := range c.Targets {
				if target.ID == id && !target.Reused {
					p.replace[c.Fingerprint] = target
					used[id] = true
					break
				}
			}
			if !used[id] {
				return errTermiusReviewChanged
			}
		default:
			return errTermiusReviewChanged
		}
	}
	return nil
}
