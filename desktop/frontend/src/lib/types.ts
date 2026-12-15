// Shared types for the per-tab pane-split layout model. See
// docs/superpowers/specs/2026-06-15-multi-pane-resize-design.md.

import type { SessionInfo } from "./connection";

export type LayoutKind = "single" | "vertical" | "horizontal" | "grid2x2";

// Direction the user requests when invoking a split shortcut. Only meaningful
// from the `single` layout — both directions promote a 2-pane layout to
// `grid2x2` because there is only one geometrically valid place to put the
// new pane in the fixed 2x2 grid.
export type SplitDir = "vertical" | "horizontal";

export type FocusDir = "left" | "right" | "up" | "down";

export interface PendingSSHPane {
  attemptId: string;
  label: string;
}

export interface Pane {
  // null = empty slot. Empty slots happen after a session ends, after a
  // picker is canceled, and in 3-filled grid2x2 (one quadrant left empty
  // after a close).
  sessionId: string | null;
  remote: boolean;
  // Frontend-only SSH connection page. It contains no credential or request
  // data; the private attempt controller owns those until a real session id
  // replaces this reference.
  pendingSSH?: PendingSSHPane;
  // Accountless Desktop attachment discovered through Rendezvous. It is
  // remote but has no Relay endpoint or fallback.
  peerDirect?: boolean;
  // lastSeenInfo carries the most recent SessionInfo we saw for this pane
  // before sweepMissingSessions nulled sessionId. Used so the TabBar can
  // still show a meaningful title ("C:\\Users\\xianj — disconnected")
  // instead of "(空)" when a remote host briefly drops, and so the user
  // can tell which tab was which.
  lastSeenInfo?: SessionInfo;
}

export interface Tab {
  id: string;            // frontend-generated uuid; Vue key only
  layout: LayoutKind;
  panes: Pane[];         // length matches layout: 1 / 2 / 2 / 4
  activePaneIdx: number; // index in panes[] of the keyboard-focused pane
  // 0.1..0.9, left column share for vertical/grid2x2. Always present so
  // callers don't branch; single/horizontal layouts ignore it.
  colRatio: number;
  // 0.1..0.9, top row share for horizontal/grid2x2. Same caveat as colRatio.
  rowRatio: number;
}

// Terminal appearance settings, resolved on the desktop side and drilled
// down as one object so PaneGrid doesn't grow a prop per setting.
//
// Task 3's SettingsTerminalAppearance.vue exports a near-identical
// TerminalAppearanceState, but types cursorStyle as `string` (its ref is
// narrowed at the call site, not at the type). Declaring the tighter union
// here rather than reusing that type keeps every consumer of this object
// (App.vue, PaneGrid.vue, TerminalView.vue) from having to re-narrow it.
export interface TerminalAppearance {
  fontHead: string;
  fontSize: number;
  lineHeight: number;
  cursorStyle: "block" | "underline" | "bar";
  cursorBlink: boolean;
  scrollback: number;
}

export const PANE_COUNT: Record<LayoutKind, number> = {
  single: 1,
  vertical: 2,
  horizontal: 2,
  grid2x2: 4,
};

export const EMPTY_PANE: Readonly<Pane> = Object.freeze({
  sessionId: null,
  remote: false,
});
