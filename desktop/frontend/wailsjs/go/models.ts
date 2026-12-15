export namespace connhealth {

	export class ByteStats {
	    in_per_sec: number;
	    out_per_sec: number;

	    static createFrom(source: any = {}) {
	        return new ByteStats(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.in_per_sec = source["in_per_sec"];
	        this.out_per_sec = source["out_per_sec"];
	    }
	}
	export class RTTSample {
	    at_ms: number;
	    rtt_ms: number;

	    static createFrom(source: any = {}) {
	        return new RTTSample(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.at_ms = source["at_ms"];
	        this.rtt_ms = source["rtt_ms"];
	    }
	}
	export class RTTStats {
	    last_ms?: number;
	    p50_ms?: number;
	    p95_ms?: number;

	    static createFrom(source: any = {}) {
	        return new RTTStats(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.last_ms = source["last_ms"];
	        this.p50_ms = source["p50_ms"];
	        this.p95_ms = source["p95_ms"];
	    }
	}
	export class ReconnectEvent {
	    at_ms: number;
	    reason: string;
	    duration_ms: number;

	    static createFrom(source: any = {}) {
	        return new ReconnectEvent(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.at_ms = source["at_ms"];
	        this.reason = source["reason"];
	        this.duration_ms = source["duration_ms"];
	    }
	}
	export class ReconnectStats {
	    count_last_hour: number;
	    last_at_ms?: number;
	    last_reason: string;
	    history: ReconnectEvent[];

	    static createFrom(source: any = {}) {
	        return new ReconnectStats(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.count_last_hour = source["count_last_hour"];
	        this.last_at_ms = source["last_at_ms"];
	        this.last_reason = source["last_reason"];
	        this.history = this.convertValues(source["history"], ReconnectEvent);
	    }

		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class Snapshot {
	    state: string;
	    rtt: RTTStats;
	    rtt_samples: RTTSample[];
	    reconnect: ReconnectStats;
	    bytes: ByteStats;
	    seq_gaps: number;

	    static createFrom(source: any = {}) {
	        return new Snapshot(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.state = source["state"];
	        this.rtt = this.convertValues(source["rtt"], RTTStats);
	        this.rtt_samples = this.convertValues(source["rtt_samples"], RTTSample);
	        this.reconnect = this.convertValues(source["reconnect"], ReconnectStats);
	        this.bytes = this.convertValues(source["bytes"], ByteStats);
	        this.seq_gaps = source["seq_gaps"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

}

export namespace feishu {
	
	export class Credentials {
	    AppID: string;
	    AppSecret: string;
	    EncryptKey: string;
	    VerifyToken: string;
	
	    static createFrom(source: any = {}) {
	        return new Credentials(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.AppID = source["AppID"];
	        this.AppSecret = source["AppSecret"];
	        this.EncryptKey = source["EncryptKey"];
	        this.VerifyToken = source["VerifyToken"];
	    }
	}

}

export namespace hookinstall {
	
	export class State {
	    enabled: boolean;
	    binary_path: string;
	    binary_ok: boolean;
	    binary_version: string;
	    settings_path: string;
	    settings_ok: boolean;
	    codex_settings_path: string;
	    codex_settings_ok: boolean;
	    codex_trust_path: string;
	    codex_trust_ok: boolean;
	    agy_settings_path: string;
	    agy_settings_ok: boolean;
	    last_error: string;
	    last_check: string;
	
	    static createFrom(source: any = {}) {
	        return new State(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.binary_path = source["binary_path"];
	        this.binary_ok = source["binary_ok"];
	        this.binary_version = source["binary_version"];
	        this.settings_path = source["settings_path"];
	        this.settings_ok = source["settings_ok"];
	        this.codex_settings_path = source["codex_settings_path"];
	        this.codex_settings_ok = source["codex_settings_ok"];
	        this.codex_trust_path = source["codex_trust_path"];
	        this.codex_trust_ok = source["codex_trust_ok"];
	        this.agy_settings_path = source["agy_settings_path"];
	        this.agy_settings_ok = source["agy_settings_ok"];
	        this.last_error = source["last_error"];
	        this.last_check = source["last_check"];
	    }
	}

}

export namespace main {
	
	export class AIInfo {
	    kind: string;
	    session_id?: string;
	    captured_at_unix?: number;
	
	    static createFrom(source: any = {}) {
	        return new AIInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.kind = source["kind"];
	        this.session_id = source["session_id"];
	        this.captured_at_unix = source["captured_at_unix"];
	    }
	}
	export class AcceptedHostKey {
	    host: string;
	    fingerprint: string;
	
	    static createFrom(source: any = {}) {
	        return new AcceptedHostKey(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.host = source["host"];
	        this.fingerprint = source["fingerprint"];
	    }
	}
	export class ActiveForward {
	    host_id: string;
	    rule_id: string;
	    kind: string;
	    listen_addr: string;
	    target?: string;
	    conns: number;
	    started_at: number;
	    running: boolean;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new ActiveForward(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.host_id = source["host_id"];
	        this.rule_id = source["rule_id"];
	        this.kind = source["kind"];
	        this.listen_addr = source["listen_addr"];
	        this.target = source["target"];
	        this.conns = source["conns"];
	        this.started_at = source["started_at"];
	        this.running = source["running"];
	        this.error = source["error"];
	    }
	}
	export class ClipboardPastePayload {
	    kind: string;
	    text?: string;
	    html?: string;
	    filename?: string;
	    content_type?: string;
	    data_base64?: string;
	    reason?: string;
	
	    static createFrom(source: any = {}) {
	        return new ClipboardPastePayload(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.kind = source["kind"];
	        this.text = source["text"];
	        this.html = source["html"];
	        this.filename = source["filename"];
	        this.content_type = source["content_type"];
	        this.data_base64 = source["data_base64"];
	        this.reason = source["reason"];
	    }
	}
	export class ConfigExport {
	    atterm_export: number;
	    exported_at: string;
	    app_version: string;
	    preferences: Record<string, Array<number>>;
	
	    static createFrom(source: any = {}) {
	        return new ConfigExport(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.atterm_export = source["atterm_export"];
	        this.exported_at = source["exported_at"];
	        this.app_version = source["app_version"];
	        this.preferences = source["preferences"];
	    }
	}
	export class ConfigSummary {
	    default_shell: string;
	    locale: string;
	    terminal_theme: string;
	    notifications_enabled: boolean;
	    shell_integration_enabled: boolean;
	    webgl_renderer_enabled: boolean;
	    logging_enabled: boolean;
	    log_file_path: string;
	    auto_check_updates: boolean;
	    command_notify_threshold_seconds: number;
	
	    static createFrom(source: any = {}) {
	        return new ConfigSummary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.default_shell = source["default_shell"];
	        this.locale = source["locale"];
	        this.terminal_theme = source["terminal_theme"];
	        this.notifications_enabled = source["notifications_enabled"];
	        this.shell_integration_enabled = source["shell_integration_enabled"];
	        this.webgl_renderer_enabled = source["webgl_renderer_enabled"];
	        this.logging_enabled = source["logging_enabled"];
	        this.log_file_path = source["log_file_path"];
	        this.auto_check_updates = source["auto_check_updates"];
	        this.command_notify_threshold_seconds = source["command_notify_threshold_seconds"];
	    }
	}
	export class CreatePeerInvitationsReq {
	    count: number;
	    valid_for_hours: number;
	    permission: string;
	    allowed_session_ids: string[];
	    can_invite: boolean;
	    can_sync_secrets: boolean;
	
	    static createFrom(source: any = {}) {
	        return new CreatePeerInvitationsReq(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.count = source["count"];
	        this.valid_for_hours = source["valid_for_hours"];
	        this.permission = source["permission"];
	        this.allowed_session_ids = source["allowed_session_ids"];
	        this.can_invite = source["can_invite"];
	        this.can_sync_secrets = source["can_sync_secrets"];
	    }
	}
	export class DebugLoggingConfig {
	    enabled: boolean;
	    scopes: string[];
	    until: string;
	
	    static createFrom(source: any = {}) {
	        return new DebugLoggingConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.scopes = source["scopes"];
	        this.until = source["until"];
	    }
	}
	export class RendezvousDiagnostics {
	    mode: string;
	    service_origin: string;
	    state: string;
	    last_registered_at?: number;
	    registration_ms?: number;
	    reachable_peers: number;
	    last_error_code?: string;
	
	    static createFrom(source: any = {}) {
	        return new RendezvousDiagnostics(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.mode = source["mode"];
	        this.service_origin = source["service_origin"];
	        this.state = source["state"];
	        this.last_registered_at = source["last_registered_at"];
	        this.registration_ms = source["registration_ms"];
	        this.reachable_peers = source["reachable_peers"];
	        this.last_error_code = source["last_error_code"];
	    }
	}
	export class RelayErrorEntry {
	    timestamp: string;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new RelayErrorEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.timestamp = source["timestamp"];
	        this.message = source["message"];
	    }
	}
	export class DiagnosticsPayload {
	    generated_at: string;
	    app_version: string;
	    os: string;
	    arch: string;
	    os_version: string;
	    webview_summary: string;
	    user_agent: string;
	    relay_url: string;
	    relay_status: string;
	    relay_token_redacted: string;
	    allow_insecure_relay: boolean;
	    remote_permission: string;
	    uplink_paused: boolean;
	    recent_relay_errors: RelayErrorEntry[];
	    rendezvous: RendezvousDiagnostics;
	    config: ConfigSummary;
	
	    static createFrom(source: any = {}) {
	        return new DiagnosticsPayload(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.generated_at = source["generated_at"];
	        this.app_version = source["app_version"];
	        this.os = source["os"];
	        this.arch = source["arch"];
	        this.os_version = source["os_version"];
	        this.webview_summary = source["webview_summary"];
	        this.user_agent = source["user_agent"];
	        this.relay_url = source["relay_url"];
	        this.relay_status = source["relay_status"];
	        this.relay_token_redacted = source["relay_token_redacted"];
	        this.allow_insecure_relay = source["allow_insecure_relay"];
	        this.remote_permission = source["remote_permission"];
	        this.uplink_paused = source["uplink_paused"];
	        this.recent_relay_errors = this.convertValues(source["recent_relay_errors"], RelayErrorEntry);
	        this.rendezvous = this.convertValues(source["rendezvous"], RendezvousDiagnostics);
	        this.config = this.convertValues(source["config"], ConfigSummary);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class DirEntry {
	    name: string;
	    isDir: boolean;
	    size?: number;
	    modTime?: number;
	
	    static createFrom(source: any = {}) {
	        return new DirEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.isDir = source["isDir"];
	        this.size = source["size"];
	        this.modTime = source["modTime"];
	    }
	}
	export class Endpoint {
	    url: string;
	    session_token: string;
	
	    static createFrom(source: any = {}) {
	        return new Endpoint(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.url = source["url"];
	        this.session_token = source["session_token"];
	    }
	}
	export class FeishuCardNotificationSettings {
	    command_success: boolean;
	    command_failure: boolean;
	    command_sealed: boolean;
	    waiting_input: boolean;
	    ask_question: boolean;
	
	    static createFrom(source: any = {}) {
	        return new FeishuCardNotificationSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.command_success = source["command_success"];
	        this.command_failure = source["command_failure"];
	        this.command_sealed = source["command_sealed"];
	        this.waiting_input = source["waiting_input"];
	        this.ask_question = source["ask_question"];
	    }
	}
	export class FeishuRemoteTerminalSettings {
	    enabled: boolean;
	    auto_attach: string;
	
	    static createFrom(source: any = {}) {
	        return new FeishuRemoteTerminalSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.auto_attach = source["auto_attach"];
	    }
	}
	export class FeishuStatusResp {
	    enabled: boolean;
	    mode: string;
	    bound: boolean;
	    open_id: string;
	    disabled: boolean;
	    relay_disabled?: boolean;
	    error?: string;
	    configured?: boolean;
	    app_id?: string;
	    app_id_hash?: string;
	    callback_url?: string;
	    connection_state?: string;
	    connection_error?: string;
	
	    static createFrom(source: any = {}) {
	        return new FeishuStatusResp(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.mode = source["mode"];
	        this.bound = source["bound"];
	        this.open_id = source["open_id"];
	        this.disabled = source["disabled"];
	        this.relay_disabled = source["relay_disabled"];
	        this.error = source["error"];
	        this.configured = source["configured"];
	        this.app_id = source["app_id"];
	        this.app_id_hash = source["app_id_hash"];
	        this.callback_url = source["callback_url"];
	        this.connection_state = source["connection_state"];
	        this.connection_error = source["connection_error"];
	    }
	}
	export class FileContent {
	    path: string;
	    data: number[];
	    isBinary: boolean;
	    truncatedAt?: number;
	
	    static createFrom(source: any = {}) {
	        return new FileContent(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.data = source["data"];
	        this.isBinary = source["isBinary"];
	        this.truncatedAt = source["truncatedAt"];
	    }
	}
	export class FileEndpoint {
	    kind: string;
	    host_id?: string;

	    static createFrom(source: any = {}) {
	        return new FileEndpoint(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.kind = source["kind"];
	        this.host_id = source["host_id"];
	    }
	}
	export class FileExplorerConfig {
	    enabled: boolean;
	    panelWidthPx: number;
	    panelCollapsed: boolean;
	    panelPerSession: boolean;
	    innerTreeRatio: number;
	    showHidden: boolean;
	    showLineNumbers: boolean;
	
	    static createFrom(source: any = {}) {
	        return new FileExplorerConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.panelWidthPx = source["panelWidthPx"];
	        this.panelCollapsed = source["panelCollapsed"];
	        this.panelPerSession = source["panelPerSession"];
	        this.innerTreeRatio = source["innerTreeRatio"];
	        this.showHidden = source["showHidden"];
	        this.showLineNumbers = source["showLineNumbers"];
	    }
	}
	export class FileMetaInfo {
	    path: string;
	    size: number;
	    modTime: number;
	    isBinary: boolean;
	
	    static createFrom(source: any = {}) {
	        return new FileMetaInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.size = source["size"];
	        this.modTime = source["modTime"];
	        this.isBinary = source["isBinary"];
	    }
	}
	export class FileTransferHostKeyPrompt {
	    fingerprint: string;
	    host: string;
	    hop_index: number;
	    hop_name: string;

	    static createFrom(source: any = {}) {
	        return new FileTransferHostKeyPrompt(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.fingerprint = source["fingerprint"];
	        this.host = source["host"];
	        this.hop_index = source["hop_index"];
	        this.hop_name = source["hop_name"];
	    }
	}
	export class FileTransferJob {
	    id: string;
	    state: string;
	    current_path: string;
	    error?: string;
	    bytes_done: number;
	    bytes_total: number;
	    entries_done: number;
	    entries_total: number;
	    warnings: string[];
	    host_key?: FileTransferHostKeyPrompt;
	    credential_host_id?: string;

	    static createFrom(source: any = {}) {
	        return new FileTransferJob(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.state = source["state"];
	        this.current_path = source["current_path"];
	        this.error = source["error"];
	        this.bytes_done = source["bytes_done"];
	        this.bytes_total = source["bytes_total"];
	        this.entries_done = source["entries_done"];
	        this.entries_total = source["entries_total"];
	        this.warnings = source["warnings"];
	        this.host_key = this.convertValues(source["host_key"], FileTransferHostKeyPrompt);
	        this.credential_host_id = source["credential_host_id"];
	    }

		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ForwardRule {
	    id: string;
	    kind: string;
	    bind_addr?: string;
	    bind_port: string;
	    target_host?: string;
	    target_port?: string;
	    note?: string;
	
	    static createFrom(source: any = {}) {
	        return new ForwardRule(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.kind = source["kind"];
	        this.bind_addr = source["bind_addr"];
	        this.bind_port = source["bind_port"];
	        this.target_host = source["target_host"];
	        this.target_port = source["target_port"];
	        this.note = source["note"];
	    }
	}
	export class FrontendLogRecord {
	    timestamp_ms: number;
	    level: string;
	    tag: string;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new FrontendLogRecord(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.timestamp_ms = source["timestamp_ms"];
	        this.level = source["level"];
	        this.tag = source["tag"];
	        this.message = source["message"];
	    }
	}
	export class HostInfo {
	    host_id: string;
	    host: string;
	    user: string;
	
	    static createFrom(source: any = {}) {
	        return new HostInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.host_id = source["host_id"];
	        this.host = source["host"];
	        this.user = source["user"];
	    }
	}
	export class ImportChange {
	    key: string;
	    action: string;
	    detail?: string;
	
	    static createFrom(source: any = {}) {
	        return new ImportChange(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.key = source["key"];
	        this.action = source["action"];
	        this.detail = source["detail"];
	    }
	}
	export class ImportPreview {
	    changes: ImportChange[];
	    skipped: string[];
	
	    static createFrom(source: any = {}) {
	        return new ImportPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.changes = this.convertValues(source["changes"], ImportChange);
	        this.skipped = source["skipped"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ImportReport {
	    applied: ImportChange[];
	    skipped: string[];
	
	    static createFrom(source: any = {}) {
	        return new ImportReport(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.applied = this.convertValues(source["applied"], ImportChange);
	        this.skipped = source["skipped"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class JoinPeerSpaceReq {
	    connection_bundle: string;
	    expected_fingerprint: string;
	
	    static createFrom(source: any = {}) {
	        return new JoinPeerSpaceReq(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.connection_bundle = source["connection_bundle"];
	        this.expected_fingerprint = source["expected_fingerprint"];
	    }
	}
	export class KnownHostEntry {
	    host: string;
	    fingerprint: string;
	
	    static createFrom(source: any = {}) {
	        return new KnownHostEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.host = source["host"];
	        this.fingerprint = source["fingerprint"];
	    }
	}
	export class LogPreview {
	    path: string;
	    exists: boolean;
	    truncated: boolean;
	    content: string;
	
	    static createFrom(source: any = {}) {
	        return new LogPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.exists = source["exists"];
	        this.truncated = source["truncated"];
	        this.content = source["content"];
	    }
	}
	export class LoggingConfig {
	    enabled: boolean;
	    path: string;
	    effective_path: string;
	    dev_dual_output: boolean;
	    level: string;
	
	    static createFrom(source: any = {}) {
	        return new LoggingConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.path = source["path"];
	        this.effective_path = source["effective_path"];
	        this.dev_dual_output = source["dev_dual_output"];
	        this.level = source["level"];
	    }
	}
	export class NativeDirectStartRequest {
	    id: string;
	    session_id: string;
	    since_seq: number;
	    client_instance_id: string;
	    route?: string;
	
	    static createFrom(source: any = {}) {
	        return new NativeDirectStartRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.session_id = source["session_id"];
	        this.since_seq = source["since_seq"];
	        this.client_instance_id = source["client_instance_id"];
	        this.route = source["route"];
	    }
	}
	export class NewSessionReq {
	    command: string;
	    args?: string[];
	    cwd?: string;
	    cols?: number;
	    rows?: number;
	    recovered?: boolean;
	    ai_kind?: string;
	    initial_ai_session_id?: string;
	    initial_ai_command_line?: string;
	    input_history_from_session_id?: string;
	
	    static createFrom(source: any = {}) {
	        return new NewSessionReq(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.command = source["command"];
	        this.args = source["args"];
	        this.cwd = source["cwd"];
	        this.cols = source["cols"];
	        this.rows = source["rows"];
	        this.recovered = source["recovered"];
	        this.ai_kind = source["ai_kind"];
	        this.initial_ai_session_id = source["initial_ai_session_id"];
	        this.initial_ai_command_line = source["initial_ai_command_line"];
	        this.input_history_from_session_id = source["input_history_from_session_id"];
	    }
	}
	export class NewSessionResp {
	    session_id: string;
	
	    static createFrom(source: any = {}) {
	        return new NewSessionResp(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.session_id = source["session_id"];
	    }
	}
	export class PairingTokenResponse {
	    token: string;
	    expires_at: number;
	    qr_url: string;
	    wrapped: boolean;
	
	    static createFrom(source: any = {}) {
	        return new PairingTokenResponse(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.token = source["token"];
	        this.expires_at = source["expires_at"];
	        this.qr_url = source["qr_url"];
	        this.wrapped = source["wrapped"];
	    }
	}
	export class PaneSnapshot {
	    slot: number;
	    remote?: boolean;
	    reattach?: boolean;
	    host_id?: string;
	    session_id?: string;
	    shell: string;
	    shell_args?: string[];
	    last_cwd?: string;
	    session_type?: string;
	    last_command_line?: string;
	    title?: string;
	    ai?: AIInfo;
	
	    static createFrom(source: any = {}) {
	        return new PaneSnapshot(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.slot = source["slot"];
	        this.remote = source["remote"];
	        this.reattach = source["reattach"];
	        this.host_id = source["host_id"];
	        this.session_id = source["session_id"];
	        this.shell = source["shell"];
	        this.shell_args = source["shell_args"];
	        this.last_cwd = source["last_cwd"];
	        this.session_type = source["session_type"];
	        this.last_command_line = source["last_command_line"];
	        this.title = source["title"];
	        this.ai = this.convertValues(source["ai"], AIInfo);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class PeerConfigSyncStatus {
	    configured: boolean;
	    local_operations: number;
	    pending_operations: number;
	    replica_devices: number;
	    active_remote_members: number;
	    acknowledging_peers: number;
	    last_exchange_at?: number;
	    pending_import_records: number;
	    pending_import_captured_at?: number;
	
	    static createFrom(source: any = {}) {
	        return new PeerConfigSyncStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.configured = source["configured"];
	        this.local_operations = source["local_operations"];
	        this.pending_operations = source["pending_operations"];
	        this.replica_devices = source["replica_devices"];
	        this.active_remote_members = source["active_remote_members"];
	        this.acknowledging_peers = source["acknowledging_peers"];
	        this.last_exchange_at = source["last_exchange_at"];
	        this.pending_import_records = source["pending_import_records"];
	        this.pending_import_captured_at = source["pending_import_captured_at"];
	    }
	}
	export class PeerConnectionPreview {
	    space_id: string;
	    fingerprint: string;
	    issuer_peer_id: string;
	    permission: string;
	    allowed_session_ids: string[];
	    can_invite: boolean;
	    can_sync_secrets: boolean;
	    invitation_expires_at: number;
	    bundle_expires_at: number;
	    route_kind: string;
	    route_url: string;
	
	    static createFrom(source: any = {}) {
	        return new PeerConnectionPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.space_id = source["space_id"];
	        this.fingerprint = source["fingerprint"];
	        this.issuer_peer_id = source["issuer_peer_id"];
	        this.permission = source["permission"];
	        this.allowed_session_ids = source["allowed_session_ids"];
	        this.can_invite = source["can_invite"];
	        this.can_sync_secrets = source["can_sync_secrets"];
	        this.invitation_expires_at = source["invitation_expires_at"];
	        this.bundle_expires_at = source["bundle_expires_at"];
	        this.route_kind = source["route_kind"];
	        this.route_url = source["route_url"];
	    }
	}
	export class PeerInvitation {
	    invite_id: string;
	    batch_id: string;
	    token: string;
	    expires_at: number;
	    consumed_at?: number;
	    consumed_by_peer_id?: string;
	    revoked_at?: number;
	
	    static createFrom(source: any = {}) {
	        return new PeerInvitation(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.invite_id = source["invite_id"];
	        this.batch_id = source["batch_id"];
	        this.token = source["token"];
	        this.expires_at = source["expires_at"];
	        this.consumed_at = source["consumed_at"];
	        this.consumed_by_peer_id = source["consumed_by_peer_id"];
	        this.revoked_at = source["revoked_at"];
	    }
	}
	export class PeerManualLANRoute {
	    host: string;
	    port: number;
	    fingerprint: string;
	
	    static createFrom(source: any = {}) {
	        return new PeerManualLANRoute(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.host = source["host"];
	        this.port = source["port"];
	        this.fingerprint = source["fingerprint"];
	    }
	}
	export class PeerLANConfig {
	    lan_only: boolean;
	    enabled: boolean;
	    auto_discovery: boolean;
	    advertise_host: string;
	    port: number;
	    routes: PeerManualLANRoute[];
	    running: boolean;
	    discovery_running: boolean;
	    listen_address?: string;
	    last_error?: string;
	    discovery_last_error?: string;
	
	    static createFrom(source: any = {}) {
	        return new PeerLANConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.lan_only = source["lan_only"];
	        this.enabled = source["enabled"];
	        this.auto_discovery = source["auto_discovery"];
	        this.advertise_host = source["advertise_host"];
	        this.port = source["port"];
	        this.routes = this.convertValues(source["routes"], PeerManualLANRoute);
	        this.running = source["running"];
	        this.discovery_running = source["discovery_running"];
	        this.listen_address = source["listen_address"];
	        this.last_error = source["last_error"];
	        this.discovery_last_error = source["discovery_last_error"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class PeerMember {
	    peer_id: string;
	    grant_serial: string;
	    issuer_peer_id: string;
	    permission: string;
	    allowed_session_ids: string[];
	    can_invite: boolean;
	    can_sync_secrets: boolean;
	    issued_at: number;
	    expires_at?: number;
	    revoked_at?: number;
	    status: string;
	    local: boolean;
	    can_revoke: boolean;
	    last_exchange_at?: number;
	
	    static createFrom(source: any = {}) {
	        return new PeerMember(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.peer_id = source["peer_id"];
	        this.grant_serial = source["grant_serial"];
	        this.issuer_peer_id = source["issuer_peer_id"];
	        this.permission = source["permission"];
	        this.allowed_session_ids = source["allowed_session_ids"];
	        this.can_invite = source["can_invite"];
	        this.can_sync_secrets = source["can_sync_secrets"];
	        this.issued_at = source["issued_at"];
	        this.expires_at = source["expires_at"];
	        this.revoked_at = source["revoked_at"];
	        this.status = source["status"];
	        this.local = source["local"];
	        this.can_revoke = source["can_revoke"];
	        this.last_exchange_at = source["last_exchange_at"];
	    }
	}
	export class PeerQuickTunnelStatus {
	    running: boolean;
	    starting: boolean;
	    public_url?: string;
	    local_origin?: string;
	    managed_supported: boolean;
	    managed_installed: boolean;
	    system_available: boolean;
	    managed_version?: string;
	    managed_asset?: string;
	    managed_sha256?: string;
	
	    static createFrom(source: any = {}) {
	        return new PeerQuickTunnelStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.running = source["running"];
	        this.starting = source["starting"];
	        this.public_url = source["public_url"];
	        this.local_origin = source["local_origin"];
	        this.managed_supported = source["managed_supported"];
	        this.managed_installed = source["managed_installed"];
	        this.system_available = source["system_available"];
	        this.managed_version = source["managed_version"];
	        this.managed_asset = source["managed_asset"];
	        this.managed_sha256 = source["managed_sha256"];
	    }
	}
	export class PeerRendezvousConfig {
	    mode: string;
	    url: string;
	    websocket_url: string;
	    health_url: string;
	    stun_mode: string;
	    stun_urls: string[];
	    turn_enabled: boolean;
	    turn_urls: string[];
	    turn_username: string;
	    turn_credential_configured: boolean;
	
	    static createFrom(source: any = {}) {
	        return new PeerRendezvousConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.mode = source["mode"];
	        this.url = source["url"];
	        this.websocket_url = source["websocket_url"];
	        this.health_url = source["health_url"];
	        this.stun_mode = source["stun_mode"];
	        this.stun_urls = source["stun_urls"];
	        this.turn_enabled = source["turn_enabled"];
	        this.turn_urls = source["turn_urls"];
	        this.turn_username = source["turn_username"];
	        this.turn_credential_configured = source["turn_credential_configured"];
	    }
	}
	export class PeerRendezvousStatus {
	    mode: string;
	    state: string;
	    url?: string;
	    last_registered_at?: number;
	    registration_ms?: number;
	    reachable_peers: number;
	    last_error_code?: string;
	    next_retry_at?: number;
	
	    static createFrom(source: any = {}) {
	        return new PeerRendezvousStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.mode = source["mode"];
	        this.state = source["state"];
	        this.url = source["url"];
	        this.last_registered_at = source["last_registered_at"];
	        this.registration_ms = source["registration_ms"];
	        this.reachable_peers = source["reachable_peers"];
	        this.last_error_code = source["last_error_code"];
	        this.next_retry_at = source["next_retry_at"];
	    }
	}
	export class PeerRouteImportResult {
	    issuer_peer_id: string;
	    quick_tunnel: boolean;
	    manual_lan: boolean;
	    expires_at: number;
	
	    static createFrom(source: any = {}) {
	        return new PeerRouteImportResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.issuer_peer_id = source["issuer_peer_id"];
	        this.quick_tunnel = source["quick_tunnel"];
	        this.manual_lan = source["manual_lan"];
	        this.expires_at = source["expires_at"];
	    }
	}
	export class PeerSessionRouteStatus {
	    direct: boolean;
	    lan: boolean;
	    quick_tunnel: boolean;
	
	    static createFrom(source: any = {}) {
	        return new PeerSessionRouteStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.direct = source["direct"];
	        this.lan = source["lan"];
	        this.quick_tunnel = source["quick_tunnel"];
	    }
	}
	export class PeerSpaceStatus {
	    configured: boolean;
	    peer_id?: string;
	    space_id?: string;
	    genesis_hash?: string;
	    created_at?: number;
	    open_invitations: number;
	    used_invitations: number;
	    revoked_invitations: number;
	    expired_invitations: number;
	
	    static createFrom(source: any = {}) {
	        return new PeerSpaceStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.configured = source["configured"];
	        this.peer_id = source["peer_id"];
	        this.space_id = source["space_id"];
	        this.genesis_hash = source["genesis_hash"];
	        this.created_at = source["created_at"];
	        this.open_invitations = source["open_invitations"];
	        this.used_invitations = source["used_invitations"];
	        this.revoked_invitations = source["revoked_invitations"];
	        this.expired_invitations = source["expired_invitations"];
	    }
	}
	export class PeerTrafficRow {
	    day: string;
	    route: string;
	    bytes_sent: number;
	    bytes_received: number;
	    records_sent: number;
	    records_received: number;
	
	    static createFrom(source: any = {}) {
	        return new PeerTrafficRow(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.day = source["day"];
	        this.route = source["route"];
	        this.bytes_sent = source["bytes_sent"];
	        this.bytes_received = source["bytes_received"];
	        this.records_sent = source["records_sent"];
	        this.records_received = source["records_received"];
	    }
	}
	export class WidgetConfig {
	    enabled: boolean;
	    aiOnly: boolean;
	    collapsed: boolean;
	    minimized: boolean;
	    windowX: number;
	    windowY: number;
	    mutedUntilUnix: number;
	
	    static createFrom(source: any = {}) {
	        return new WidgetConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.aiOnly = source["aiOnly"];
	        this.collapsed = source["collapsed"];
	        this.minimized = source["minimized"];
	        this.windowX = source["windowX"];
	        this.windowY = source["windowY"];
	        this.mutedUntilUnix = source["mutedUntilUnix"];
	    }
	}
	export class ShortcutsConfig {
	    bindings: Record<string, string>;
	
	    static createFrom(source: any = {}) {
	        return new ShortcutsConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.bindings = source["bindings"];
	    }
	}
	export class TranslateConfig {
	    enabled: boolean;
	    provider: string;
	    baseUrl: string;
	    apiKey: string;
	    model: string;
	    defaultTargetLang: string;
	    extraParams: string;
	
	    static createFrom(source: any = {}) {
	        return new TranslateConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.provider = source["provider"];
	        this.baseUrl = source["baseUrl"];
	        this.apiKey = source["apiKey"];
	        this.model = source["model"];
	        this.defaultTargetLang = source["defaultTargetLang"];
	        this.extraParams = source["extraParams"];
	    }
	}
	export class PluginConfig {
	    fileExplorer: FileExplorerConfig;
	    translate: TranslateConfig;
	    shortcuts: ShortcutsConfig;
	    widget: WidgetConfig;
	
	    static createFrom(source: any = {}) {
	        return new PluginConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.fileExplorer = this.convertValues(source["fileExplorer"], FileExplorerConfig);
	        this.translate = this.convertValues(source["translate"], TranslateConfig);
	        this.shortcuts = this.convertValues(source["shortcuts"], ShortcutsConfig);
	        this.widget = this.convertValues(source["widget"], WidgetConfig);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class PromptHistoryItem {
	    text: string;
	    last_used_at: number;
	
	    static createFrom(source: any = {}) {
	        return new PromptHistoryItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.text = source["text"];
	        this.last_used_at = source["last_used_at"];
	    }
	}
	export class PromptHistoryPage {
	    items: PromptHistoryItem[];
	    next_cursor: string;
	    total: number;
	
	    static createFrom(source: any = {}) {
	        return new PromptHistoryPage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = this.convertValues(source["items"], PromptHistoryItem);
	        this.next_cursor = source["next_cursor"];
	        this.total = source["total"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class PromptHistoryStatus {
	    enabled: boolean;
	    count: number;
	
	    static createFrom(source: any = {}) {
	        return new PromptHistoryStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.count = source["count"];
	    }
	}
	export class QuickTemplate {
	    id: string;
	    label: string;
	    text: string;
	    hotkey?: string;
	
	    static createFrom(source: any = {}) {
	        return new QuickTemplate(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.label = source["label"];
	        this.text = source["text"];
	        this.hotkey = source["hotkey"];
	    }
	}
	export class ReceivedFileEntry {
	    name: string;
	    bytes: number;
	    received_at: number;
	
	    static createFrom(source: any = {}) {
	        return new ReceivedFileEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.bytes = source["bytes"];
	        this.received_at = source["received_at"];
	    }
	}
	export class ReceivedFilesSessionEntry {
	    session_id: string;
	    session_name: string;
	    bytes: number;
	    files: ReceivedFileEntry[];
	
	    static createFrom(source: any = {}) {
	        return new ReceivedFilesSessionEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.session_id = source["session_id"];
	        this.session_name = source["session_name"];
	        this.bytes = source["bytes"];
	        this.files = this.convertValues(source["files"], ReceivedFileEntry);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ReceivedFilesSummary {
	    total_bytes: number;
	    sessions: ReceivedFilesSessionEntry[];
	
	    static createFrom(source: any = {}) {
	        return new ReceivedFilesSummary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.total_bytes = source["total_bytes"];
	        this.sessions = this.convertValues(source["sessions"], ReceivedFilesSessionEntry);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class TabSnapshot {
	    id: string;
	    layout: string;
	    active_pane_idx: number;
	    col_ratio: number;
	    row_ratio: number;
	    panes: PaneSnapshot[];
	
	    static createFrom(source: any = {}) {
	        return new TabSnapshot(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.layout = source["layout"];
	        this.active_pane_idx = source["active_pane_idx"];
	        this.col_ratio = source["col_ratio"];
	        this.row_ratio = source["row_ratio"];
	        this.panes = this.convertValues(source["panes"], PaneSnapshot);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class RecoverySnapshot {
	    version: number;
	    host_id: string;
	    clean_shutdown: boolean;
	    saved_at_unix: number;
	    active_tab_id?: string;
	    tabs: TabSnapshot[];
	
	    static createFrom(source: any = {}) {
	        return new RecoverySnapshot(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.version = source["version"];
	        this.host_id = source["host_id"];
	        this.clean_shutdown = source["clean_shutdown"];
	        this.saved_at_unix = source["saved_at_unix"];
	        this.active_tab_id = source["active_tab_id"];
	        this.tabs = this.convertValues(source["tabs"], TabSnapshot);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class RelayConfig {
	    url: string;
	    token: string;
	    session_expires_at: number;
	    allow_insecure_relay: boolean;
	    disable_e2ee: boolean;
	    remote_permission: string;
	    last_email: string;
	    connected: boolean;
	    remote_proxy_url: string;
	    remote_http_proxy_url: string;
	    home_instance_url: string;
	    paused: boolean;
	
	    static createFrom(source: any = {}) {
	        return new RelayConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.url = source["url"];
	        this.token = source["token"];
	        this.session_expires_at = source["session_expires_at"];
	        this.allow_insecure_relay = source["allow_insecure_relay"];
	        this.disable_e2ee = source["disable_e2ee"];
	        this.remote_permission = source["remote_permission"];
	        this.last_email = source["last_email"];
	        this.connected = source["connected"];
	        this.remote_proxy_url = source["remote_proxy_url"];
	        this.remote_http_proxy_url = source["remote_http_proxy_url"];
	        this.home_instance_url = source["home_instance_url"];
	        this.paused = source["paused"];
	    }
	}
	
	export class RelayMe {
	    user_id: string;
	    email: string;
	    is_admin: boolean;
	
	    static createFrom(source: any = {}) {
	        return new RelayMe(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.user_id = source["user_id"];
	        this.email = source["email"];
	        this.is_admin = source["is_admin"];
	    }
	}
	export class RelaySessionRow {
	    id_hash: string;
	    user_agent: string;
	    ip_prefix: string;
	    created_at: number;
	    expires_at: number;
	    last_seen_at: number;
	    is_online: boolean;
	    is_current: boolean;
	
	    static createFrom(source: any = {}) {
	        return new RelaySessionRow(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id_hash = source["id_hash"];
	        this.user_agent = source["user_agent"];
	        this.ip_prefix = source["ip_prefix"];
	        this.created_at = source["created_at"];
	        this.expires_at = source["expires_at"];
	        this.last_seen_at = source["last_seen_at"];
	        this.is_online = source["is_online"];
	        this.is_current = source["is_current"];
	    }
	}
	
	export class SFTPListing {
	    path: string;
	    entries: DirEntry[];
	    truncated: boolean;
	    total: number;
	
	    static createFrom(source: any = {}) {
	        return new SFTPListing(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.entries = this.convertValues(source["entries"], DirEntry);
	        this.truncated = source["truncated"];
	        this.total = source["total"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class SFTPSourceInfo {
	    host_id: string;
	    initial_dir: string;

	    static createFrom(source: any = {}) {
	        return new SFTPSourceInfo(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.host_id = source["host_id"];
	        this.initial_dir = source["initial_dir"];
	    }
	}
	export class SSHConfigImportSkipped {
	    alias: string;
	    reason: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHConfigImportSkipped(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.alias = source["alias"];
	        this.reason = source["reason"];
	    }
	}
	export class SSHProxy {
	    kind: string;
	    host: string;
	    port: string;
	    username?: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHProxy(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.kind = source["kind"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.username = source["username"];
	    }
	}
	export class SSHHost {
	    id: string;
	    alias?: string;
	    host: string;
	    port?: string;
	    user: string;
	    auth_kind: string;
	    key_id?: string;
	    tags?: string[];
	    group_path?: string[];
	    note?: string;
	    last_used_at?: number;
	    terminal_appearance?: proto.TerminalAppearanceOverride;
	    startup_command?: string;
	    startup_delay_ms?: number;
	    identity_file?: string;
	    proxy_jump?: string;
	    proxy_command?: string;
	    proxy?: SSHProxy;
	    forwards?: ForwardRule[];
	
	    static createFrom(source: any = {}) {
	        return new SSHHost(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.alias = source["alias"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.user = source["user"];
	        this.auth_kind = source["auth_kind"];
	        this.key_id = source["key_id"];
	        this.tags = source["tags"];
	        this.group_path = source["group_path"];
	        this.note = source["note"];
	        this.last_used_at = source["last_used_at"];
	        this.terminal_appearance = this.convertValues(source["terminal_appearance"], proto.TerminalAppearanceOverride);
	        this.startup_command = source["startup_command"];
	        this.startup_delay_ms = source["startup_delay_ms"];
	        this.identity_file = source["identity_file"];
	        this.proxy_jump = source["proxy_jump"];
	        this.proxy_command = source["proxy_command"];
	        this.proxy = this.convertValues(source["proxy"], SSHProxy);
	        this.forwards = this.convertValues(source["forwards"], ForwardRule);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class SSHConfigImportPreview {
	    entries: SSHHost[];
	    skipped: SSHConfigImportSkipped[];
	    note: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHConfigImportPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.entries = this.convertValues(source["entries"], SSHHost);
	        this.skipped = this.convertValues(source["skipped"], SSHConfigImportSkipped);
	        this.note = source["note"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class SSHConnectReq {
	    host: string;
	    port?: string;
	    user: string;
	    auth_kind: string;
	    password?: string;
	    private_key?: string;
	    passphrase?: string;
	    cols?: number;
	    rows?: number;
	    accepted_host_key_host?: string;
	    accepted_host_key_fingerprint?: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHConnectReq(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.host = source["host"];
	        this.port = source["port"];
	        this.user = source["user"];
	        this.auth_kind = source["auth_kind"];
	        this.password = source["password"];
	        this.private_key = source["private_key"];
	        this.passphrase = source["passphrase"];
	        this.cols = source["cols"];
	        this.rows = source["rows"];
	        this.accepted_host_key_host = source["accepted_host_key_host"];
	        this.accepted_host_key_fingerprint = source["accepted_host_key_fingerprint"];
	    }
	}
	
	export class SSHKey {
	    id: string;
	    name: string;
	    key_type?: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHKey(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.key_type = source["key_type"];
	    }
	}
	export class SSHKeyFileContent {
	    name: string;
	    content: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHKeyFileContent(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.content = source["content"];
	    }
	}
	export class SSHKeySecret {
	    private_key: string;
	    passphrase?: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHKeySecret(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.private_key = source["private_key"];
	        this.passphrase = source["passphrase"];
	    }
	}
	
	export class ServicePreviewMapping {
	    service_id: string;
	    client_ticket: string;
	    client_to_host_key: number[];
	    host_to_client_key: number[];
	    port: number;
	    path_prefix?: string;
	    peer_attempt_id?: string;
	
	    static createFrom(source: any = {}) {
	        return new ServicePreviewMapping(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.service_id = source["service_id"];
	        this.client_ticket = source["client_ticket"];
	        this.client_to_host_key = source["client_to_host_key"];
	        this.host_to_client_key = source["host_to_client_key"];
	        this.port = source["port"];
	        this.path_prefix = source["path_prefix"];
	        this.peer_attempt_id = source["peer_attempt_id"];
	    }
	}
	export class ServicePreviewRebindRequest {
	    gateway_id: string;
	    mapping_index: number;
	    service_id: string;
	    client_ticket: string;
	    client_to_host_key: number[];
	    host_to_client_key: number[];
	    peer_attempt_id?: string;
	
	    static createFrom(source: any = {}) {
	        return new ServicePreviewRebindRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.gateway_id = source["gateway_id"];
	        this.mapping_index = source["mapping_index"];
	        this.service_id = source["service_id"];
	        this.client_ticket = source["client_ticket"];
	        this.client_to_host_key = source["client_to_host_key"];
	        this.host_to_client_key = source["host_to_client_key"];
	        this.peer_attempt_id = source["peer_attempt_id"];
	    }
	}
	export class ServicePreviewStartRequest {
	    mappings?: ServicePreviewMapping[];
	    service_id: string;
	    client_ticket: string;
	    client_to_host_key: number[];
	    host_to_client_key: number[];
	
	    static createFrom(source: any = {}) {
	        return new ServicePreviewStartRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.mappings = this.convertValues(source["mappings"], ServicePreviewMapping);
	        this.service_id = source["service_id"];
	        this.client_ticket = source["client_ticket"];
	        this.client_to_host_key = source["client_to_host_key"];
	        this.host_to_client_key = source["host_to_client_key"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ServicePreviewStartResponse {
	    id: string;
	    url: string;
	
	    static createFrom(source: any = {}) {
	        return new ServicePreviewStartResponse(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.url = source["url"];
	    }
	}
	export class SessionInputHistoryItem {
	    text: string;
	    submitted_at_unix_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new SessionInputHistoryItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.text = source["text"];
	        this.submitted_at_unix_ms = source["submitted_at_unix_ms"];
	    }
	}
	export class SessionInputHistoryResult {
	    items: SessionInputHistoryItem[];
	    truncated: boolean;
	
	    static createFrom(source: any = {}) {
	        return new SessionInputHistoryResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = this.convertValues(source["items"], SessionInputHistoryItem);
	        this.truncated = source["truncated"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class SetPeerLANConfigReq {
	    lan_only: boolean;
	    enabled: boolean;
	    auto_discovery: boolean;
	    advertise_host: string;
	    port: number;
	    routes: PeerManualLANRoute[];
	
	    static createFrom(source: any = {}) {
	        return new SetPeerLANConfigReq(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.lan_only = source["lan_only"];
	        this.enabled = source["enabled"];
	        this.auto_discovery = source["auto_discovery"];
	        this.advertise_host = source["advertise_host"];
	        this.port = source["port"];
	        this.routes = this.convertValues(source["routes"], PeerManualLANRoute);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class SetPeerRendezvousConfigReq {
	    mode: string;
	    url: string;
	    stun_mode: string;
	    stun_urls: string[];
	    turn_enabled: boolean;
	    turn_urls: string[];
	    turn_username: string;
	    turn_credential: string;
	
	    static createFrom(source: any = {}) {
	        return new SetPeerRendezvousConfigReq(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.mode = source["mode"];
	        this.url = source["url"];
	        this.stun_mode = source["stun_mode"];
	        this.stun_urls = source["stun_urls"];
	        this.turn_enabled = source["turn_enabled"];
	        this.turn_urls = source["turn_urls"];
	        this.turn_username = source["turn_username"];
	        this.turn_credential = source["turn_credential"];
	    }
	}
	
	export class SignOutOthersResult {
	    deleted: number;
	
	    static createFrom(source: any = {}) {
	        return new SignOutOthersResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.deleted = source["deleted"];
	    }
	}
	export class Snippet {
	    id: string;
	    label: string;
	    text: string;
	
	    static createFrom(source: any = {}) {
	        return new Snippet(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.label = source["label"];
	        this.text = source["text"];
	    }
	}
	export class StartFileTransferReq {
	    source: FileEndpoint;
	    destination: FileEndpoint;
	    paths: string[];
	    destination_dir: string;
	    conflict: string;
	    accepted_host_key: AcceptedHostKey;

	    static createFrom(source: any = {}) {
	        return new StartFileTransferReq(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.source = this.convertValues(source["source"], FileEndpoint);
	        this.destination = this.convertValues(source["destination"], FileEndpoint);
	        this.paths = source["paths"];
	        this.destination_dir = source["destination_dir"];
	        this.conflict = source["conflict"];
	        this.accepted_host_key = this.convertValues(source["accepted_host_key"], AcceptedHostKey);
	    }

		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class StartupError {
	    fatal: boolean;
	    message: string;
	    log_path: string;

	    static createFrom(source: any = {}) {
	        return new StartupError(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.fatal = source["fatal"];
	        this.message = source["message"];
	        this.log_path = source["log_path"];
	    }
	}
	export class SyncStatus {
	    state: string;
	    last_synced_at: number;
	    pending_keys: number;
	    last_error?: string;
	
	    static createFrom(source: any = {}) {
	        return new SyncStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.state = source["state"];
	        this.last_synced_at = source["last_synced_at"];
	        this.pending_keys = source["pending_keys"];
	        this.last_error = source["last_error"];
	    }
	}
	
	export class TermiusHostPreview {
	    id: string;
	    name: string;
	    host: string;
	    port: string;
	    user: string;
	    key_id: string;
	    has_password: boolean;
	    tags: string[];
	    group_path?: string[];
	    warnings: string[];
	    blocked: boolean;
	    existing: boolean;
	    forward_count: number;
	    jump_ids: string[];
	    proxy_label?: string;
	
	    static createFrom(source: any = {}) {
	        return new TermiusHostPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.user = source["user"];
	        this.key_id = source["key_id"];
	        this.has_password = source["has_password"];
	        this.tags = source["tags"];
	        this.group_path = source["group_path"];
	        this.warnings = source["warnings"];
	        this.blocked = source["blocked"];
	        this.existing = source["existing"];
	        this.forward_count = source["forward_count"];
	        this.jump_ids = source["jump_ids"];
	        this.proxy_label = source["proxy_label"];
	    }
	}
	export class TermiusSnippetPreview {
	    id: string;
	    name: string;
	    existing: boolean;
	    blocked: boolean;
	    warnings: string[];
	
	    static createFrom(source: any = {}) {
	        return new TermiusSnippetPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.existing = source["existing"];
	        this.blocked = source["blocked"];
	        this.warnings = source["warnings"];
	    }
	}
	export class TermiusKeyPreview {
	    id: string;
	    name: string;
	    valid: boolean;
	
	    static createFrom(source: any = {}) {
	        return new TermiusKeyPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.valid = source["valid"];
	    }
	}
	export class TermiusImportPreview {
	    token: string;
	    hosts: TermiusHostPreview[];
	    keys: TermiusKeyPreview[];
	    snippets: TermiusSnippetPreview[];
	
	    static createFrom(source: any = {}) {
	        return new TermiusImportPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.token = source["token"];
	        this.hosts = this.convertValues(source["hosts"], TermiusHostPreview);
	        this.keys = this.convertValues(source["keys"], TermiusKeyPreview);
	        this.snippets = this.convertValues(source["snippets"], TermiusSnippetPreview);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class TermiusKeyTarget {
	    id: string;
	    key_type: string;
	    fingerprint: string;
	    hosts: string[];
	    reused: boolean;

	    static createFrom(source: any = {}) {
	        return new TermiusKeyTarget(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.key_type = source["key_type"];
	        this.fingerprint = source["fingerprint"];
	        this.hosts = source["hosts"];
	        this.reused = source["reused"];
	    }
	}
	export class TermiusKeyConflict {
	    source_id: string;
	    name: string;
	    key_type: string;
	    fingerprint: string;
	    targets: TermiusKeyTarget[];
	    skip_hosts: string[];

	    static createFrom(source: any = {}) {
	        return new TermiusKeyConflict(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.source_id = source["source_id"];
	        this.name = source["name"];
	        this.key_type = source["key_type"];
	        this.fingerprint = source["fingerprint"];
	        this.targets = this.convertValues(source["targets"], TermiusKeyTarget);
	        this.skip_hosts = source["skip_hosts"];
	    }

		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class TermiusImportReport {
	    hosts: number;
	    keys: number;
	    snippets: number;
	    skipped: number;
	    review_id?: string;
	    conflicts?: TermiusKeyConflict[];

	    static createFrom(source: any = {}) {
	        return new TermiusImportReport(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.hosts = source["hosts"];
	        this.keys = source["keys"];
	        this.snippets = source["snippets"];
	        this.skipped = source["skipped"];
	        this.review_id = source["review_id"];
	        this.conflicts = this.convertValues(source["conflicts"], TermiusKeyConflict);
	    }

		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class TermiusKeyChoice {
	    source_id: string;
	    action: string;
	    target_id?: string;

	    static createFrom(source: any = {}) {
	        return new TermiusKeyChoice(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.source_id = source["source_id"];
	        this.action = source["action"];
	        this.target_id = source["target_id"];
	    }
	}





	export class TranslateHTTPRequest {
	    baseUrl: string;
	    apiKey: string;
	    body: string;
	    timeoutSeconds: number;
	
	    static createFrom(source: any = {}) {
	        return new TranslateHTTPRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.baseUrl = source["baseUrl"];
	        this.apiKey = source["apiKey"];
	        this.body = source["body"];
	        this.timeoutSeconds = source["timeoutSeconds"];
	    }
	}
	export class TranslateHTTPResponse {
	    status: number;
	    body: string;
	
	    static createFrom(source: any = {}) {
	        return new TranslateHTTPResponse(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.status = source["status"];
	        this.body = source["body"];
	    }
	}
	export class VersionLine {
	    minor: string;
	    latest: string;
	    notes: string;
	    asset_url: string;
	
	    static createFrom(source: any = {}) {
	        return new VersionLine(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.minor = source["minor"];
	        this.latest = source["latest"];
	        this.notes = source["notes"];
	        this.asset_url = source["asset_url"];
	    }
	}
	export class UpdateState {
	    current: string;
	    latest: string;
	    available: boolean;
	    notes: string;
	    checking: boolean;
	    last_check_at: number;
	    downloading: boolean;
	    download_pct: number;
	    ready: boolean;
	    downloaded_exists: boolean;
	    error: string;
	    asset_url: string;
	    asset_size: number;
	    download_dir: string;
	    download_path: string;
	    lines: VersionLine[];
	
	    static createFrom(source: any = {}) {
	        return new UpdateState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.current = source["current"];
	        this.latest = source["latest"];
	        this.available = source["available"];
	        this.notes = source["notes"];
	        this.checking = source["checking"];
	        this.last_check_at = source["last_check_at"];
	        this.downloading = source["downloading"];
	        this.download_pct = source["download_pct"];
	        this.ready = source["ready"];
	        this.downloaded_exists = source["downloaded_exists"];
	        this.error = source["error"];
	        this.asset_url = source["asset_url"];
	        this.asset_size = source["asset_size"];
	        this.download_dir = source["download_dir"];
	        this.download_path = source["download_path"];
	        this.lines = this.convertValues(source["lines"], VersionLine);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class VoiceInfo {
	    id: string;
	    name: string;
	    locale: string;
	    default?: boolean;

	    static createFrom(source: any = {}) {
	        return new VoiceInfo(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.locale = source["locale"];
	        this.default = source["default"];
	    }
	}
	export class VoiceCapabilities {
	    recognition: boolean;
	    synthesis: boolean;
	    onDeviceRecognition: boolean;
	    recognitionLocales: string[];
	    synthesisVoices: VoiceInfo[];

	    static createFrom(source: any = {}) {
	        return new VoiceCapabilities(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.recognition = source["recognition"];
	        this.synthesis = source["synthesis"];
	        this.onDeviceRecognition = source["onDeviceRecognition"];
	        this.recognitionLocales = source["recognitionLocales"];
	        this.synthesisVoices = this.convertValues(source["synthesisVoices"], VoiceInfo);
	    }

		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

	export class VoicePreferences {
	    announcementsEnabled: boolean;
	    announceWaitingInput: boolean;
	    announceCompleted: boolean;
	    announceFailed: boolean;
	    onlyWhenUnfocused: boolean;
	    recognitionLocale: string;
	    synthesisLocale: string;
	    synthesisVoiceId: string;
	    synthesisRate: number;

	    static createFrom(source: any = {}) {
	        return new VoicePreferences(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.announcementsEnabled = source["announcementsEnabled"];
	        this.announceWaitingInput = source["announceWaitingInput"];
	        this.announceCompleted = source["announceCompleted"];
	        this.announceFailed = source["announceFailed"];
	        this.onlyWhenUnfocused = source["onlyWhenUnfocused"];
	        this.recognitionLocale = source["recognitionLocale"];
	        this.synthesisLocale = source["synthesisLocale"];
	        this.synthesisVoiceId = source["synthesisVoiceId"];
	        this.synthesisRate = source["synthesisRate"];
	    }
	}
	export class VoiceSpeakRequest {
	    id: string;
	    text: string;
	    locale: string;
	    voiceId?: string;
	    rate: number;

	    static createFrom(source: any = {}) {
	        return new VoiceSpeakRequest(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.text = source["text"];
	        this.locale = source["locale"];
	        this.voiceId = source["voiceId"];
	        this.rate = source["rate"];
	    }
	}
	
	export class sshCredential {
	    password?: string;
	    proxy_password?: string;
	
	    static createFrom(source: any = {}) {
	        return new sshCredential(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.password = source["password"];
	        this.proxy_password = source["proxy_password"];
	    }
	}

}

export namespace proto {
	
	export class TerminalAppearanceOverride {
	    theme_id?: string;
	    font_head?: string;
	    font_size?: number;
	
	    static createFrom(source: any = {}) {
	        return new TerminalAppearanceOverride(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.theme_id = source["theme_id"];
	        this.font_head = source["font_head"];
	        this.font_size = source["font_size"];
	    }
	}

}

export namespace sshclient {
	
	export class ProxyConfig {
	    Kind: string;
	    Host: string;
	    Port: string;
	    Username: string;
	
	    static createFrom(source: any = {}) {
	        return new ProxyConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.Kind = source["Kind"];
	        this.Host = source["Host"];
	        this.Port = source["Port"];
	        this.Username = source["Username"];
	    }
	}

}

