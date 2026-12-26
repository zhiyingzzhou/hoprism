export interface paths {
    "/metrics": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Prometheus metrics when enabled on the panel listener. A configured metrics token is required, otherwise admin panel access rules apply. */
        get: operations["ReadMetrics"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["HealthCheck"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/bootstrap": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["Bootstrap"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/session": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["AuthSession"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/setup": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["AuthSetup"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/login": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["AuthLogin"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/logout": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["AuthLogout"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/auth/profile": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: operations["UpdateOwnProfile"];
        trace?: never;
    };
    "/auth/password": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["ChangeOwnPassword"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/users": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ListUsers"];
        put?: never;
        post: operations["CreateUser"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/users/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: operations["DeleteUser"];
        options?: never;
        head?: never;
        patch: operations["UpdateUser"];
        trace?: never;
    };
    "/users/{id}/reset-password": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["ResetUserPassword"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/users/{id}/revoke-sessions": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["RevokeUserSessions"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/audit-logs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ListAuditLogs"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/notifications/webhook": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ReadWebhook"];
        put: operations["SaveWebhook"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/notifications/webhook/test": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["TestWebhook"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/geoip": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ReadGeoIPStatus"];
        put?: never;
        post?: never;
        delete: operations["ResetGeoIP"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/geoip/update": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["UpdateGeoIP"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/geoip/upload": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["UploadGeoIP"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/geoip/lookup": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["LookupGeoIP"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/metrics/history": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ReadMetricsHistory"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/system-info": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ReadSystemInfo"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/system/update": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["CheckSystemUpdate"];
        put?: never;
        post: operations["StartSystemUpdate"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/system/update/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ReadSystemUpdateStatus"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/system/update/restart": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["RestartSystemForUpdate"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/system/update/rollback": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["RollbackSystemUpdate"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/workspace": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ReadWorkspace"];
        put: operations["SaveSourcePolicy"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/workspace/fake-ip-hosts/{host}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Exact DNS hostname; never a URL or IP address */
                host: string;
            };
            cookie?: never;
        };
        get?: never;
        put: operations["AllowFakeIPHost"];
        post?: never;
        delete: operations["RevokeFakeIPHost"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/overview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Read-only health summary across all configured controllers with bounded concurrency and per-instance timeout. */
        get: operations["BackendsOverview"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/probe": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Send the draft to test a new or edited connection. To test saved credentials without editing, send the saved id and expected source with no body. A source change before the probe completes returns HTTP 409. */
        post: operations["ProbeBackend"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ListBackends"];
        put?: never;
        post: operations["AddBackend"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}": {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["DescribeBackend"];
        put: operations["EditBackend"];
        post?: never;
        delete: operations["DeleteBackend"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/unlock": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["MediaItems"];
        put?: never;
        post: operations["MediaCheck"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/ip-info": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["BackendIpInfo"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/delays": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Probe multiple proxy nodes concurrently through the selected controller and stream NDJSON result batches. */
        post: operations["BatchDelays"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/core": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["CoreOperation"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/logs": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: operations["ClearBackendLogs"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/stream/{topic}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                topic: "traffic" | "memory" | "connections" | "logs" | "events";
            };
            cookie?: never;
        };
        get: operations["Stream"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/node-links": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["ConvertNodeLinks"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/webdav": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ReadWebdav"];
        put: operations["SaveWebdav"];
        post?: never;
        delete: operations["ClearWebdav"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/webdav/backups": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["RemoteBackups"];
        put?: never;
        post: operations["UploadBackup"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/webdav/backups/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["RestoreRemote"];
        delete: operations["DeleteRemote"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/panel-snapshots": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ListPanelSnapshots"];
        put?: never;
        /** @description No body creates a private snapshot. A SQLite or encrypted .hprm file imports a snapshot without restoring it. */
        post: operations["MakePanelSnapshot"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/panel-snapshots/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get: operations["ExportPanelSnapshot"];
        put?: never;
        post?: never;
        delete: operations["DeletePanelSnapshot"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/panel-snapshots/{id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Restore panel data atomically. Never publish to a controller. */
        post: operations["RestorePanelSnapshot"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/backups": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ListBackups"];
        put?: never;
        post: operations["MakeBackup"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/backups/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get: operations["ExportBackup"];
        put?: never;
        post?: never;
        delete: operations["DeleteBackup"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/backups/verge": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Stage the subscription library from a Clash Verge Rev ZIP as a local backup. Never activates it or imports host settings. */
        post: operations["ImportVergeBackup"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/backups/{id}/verge": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        /** @description ZIP with profiles.yaml and referenced files only. No host settings, controller credentials, or server-only chain state. */
        get: operations["ExportVergeBackup"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/backups/{id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["RestoreBackup"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/profiles": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ListProfiles"];
        put?: never;
        post: operations["ImportProfile"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/profiles/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get: operations["ReadProfile"];
        put: operations["EditProfile"];
        post?: never;
        delete: operations["DeleteProfile"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/profiles/{id}/refresh": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["RefreshProfile"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/profiles/delete": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Delete drafts only. An applied profile or chain member must first be replaced explicitly. */
        post: operations["DeleteProfiles"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/profiles/order": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        /** @description Save the ordering of exactly the current instance's profiles; never publishes. */
        put: operations["OrderProfiles"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/profiles/{id}/rule-hints": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get: operations["RuleHints"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/documents/{kind}/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                kind: "profile" | "global";
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get: operations["ReadDocument"];
        put: operations["SaveDocument"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/enhancements": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ReadEnhancements"];
        put: operations["SaveEnhancements"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/enhancements/console": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ScriptConsole"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/profile-settings": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ReadProfileSettings"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: operations["SaveProfileSettings"];
        trace?: never;
    };
    "/backends/{backend}/tun": {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        /** @description Read TUN state and parameter availability from the selected controller. Never starts a device or changes routes. */
        get: operations["ReadTun"];
        /** @description Set only the requested runtime switch; success requires a matching read-back from the same controller. */
        put: operations["SetTun"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/tun/settings": {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ReadTunSettings"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** @description Apply only edited fields to the observed TUN revision. Preserve the current switch and verify the returned settings. */
        patch: operations["EditTunSettings"];
        trace?: never;
    };
    "/backends/{backend}/proxy-pac": {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ReadProxyPAC"];
        /** @description Save the draft and publish the PAC. Editing a publication preserves its URL. */
        put: operations["PublishProxyPAC"];
        post?: never;
        /** @description Revoke the URL and retain its configuration for further editing. */
        delete: operations["RevokeProxyPAC"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/proxy-pac/preview": {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Generate and validate script source without executing or publishing it. */
        post: operations["PreviewProxyPAC"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/proxy-pac/{token}/proxy.pac": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                token: string;
            };
            cookie?: never;
        };
        /** @description Retrieve a published PAC using its revocable, instance-scoped URL. */
        get: operations["ServeProxyPAC"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/proxy-group-order": {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ProxyGroupOrder"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/export/config.yaml": {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        /** @description Download the portable effective configuration for this instance; never reconstruct an unknown remote boot file from runtime summaries. */
        get: operations["ExportMihomo"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/runtime-profile": {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["RuntimeProfile"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/rule-source": {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ReadRuleSource"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: operations["ChangeSourceRule"];
        trace?: never;
    };
    "/backends/{backend}/baseline": {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
                /** @description Opaque version returned by GET state for this instance */
                "X-Hoprism-Revision": components["parameters"]["ExpectedRevision"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        /** @description Save the operator-supplied complete boot document locally, without contacting the controller to apply it. */
        put: operations["SaveBaseline"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/state": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["ReadState"];
        put: operations["Activate"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/state/preview": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Compute a read-only YAML diff between the confirmed running configuration and the candidate activation without writing to the controller or database. */
        post: operations["PreviewActivation"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/state/restore": {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
                /** @description Opaque version returned by GET state for this instance */
                "X-Hoprism-Revision": components["parameters"]["ExpectedRevision"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Restore the last confirmed published configuration when the managed core has reverted cleanly to its verified startup baseline (revertedToBaseline is true). */
        post: operations["RestorePublished"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/revisions": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        get: operations["Revisions"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/revisions/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["RestoreRevision"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backends/{backend}/revisions/{id}/preview": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        /** @description Compute a read-only YAML diff between the confirmed running configuration and a stored historical revision without writing to the controller. */
        get: operations["PreviewRevision"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["ReadSettings"];
        /** @description Replace the full document, for explicit imports only. */
        put: operations["WriteSettings"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** @description Atomically merge edited preferences (RFC 7396). A multipart request also assigns an uploaded image to one group. The 64 KiB preference limit applies to the JSON, excluding image bytes. */
        patch: operations["UpdateSettings"];
        trace?: never;
    };
    "/group-icons/{digest}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["GetGroupIcon"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /** @enum {string} */
        UserRole: "admin" | "user";
        /** @enum {string} */
        BackendScope: "all" | "selected";
        /** @enum {string} */
        BackendPermission: "readonly" | "operate";
        SessionUser: {
            id: string;
            username: string;
            displayName: string;
            role: components["schemas"]["UserRole"];
            backendScope: components["schemas"]["BackendScope"];
            defaultPermission: components["schemas"]["BackendPermission"];
            backendPermissions: {
                [key: string]: components["schemas"]["BackendPermission"];
            };
        };
        AuthSession: {
            setupRequired: boolean;
            authenticated: boolean;
            user?: components["schemas"]["SessionUser"];
        };
        AuthSetupRequest: {
            username: string;
            displayName?: string;
            password: string;
        };
        AuthLoginRequest: {
            username: string;
            password: string;
        };
        UserRecord: {
            id: string;
            username: string;
            displayName: string;
            role: components["schemas"]["UserRole"];
            backendScope: components["schemas"]["BackendScope"];
            defaultPermission: components["schemas"]["BackendPermission"];
            backendPermissions: {
                [key: string]: components["schemas"]["BackendPermission"];
            };
            disabled: boolean;
            createdAt: string;
            updatedAt: string;
            lastLoginAt: string;
        };
        CreateUserRequest: {
            username: string;
            displayName?: string;
            password: string;
            role: components["schemas"]["UserRole"];
            backendScope: components["schemas"]["BackendScope"];
            defaultPermission?: components["schemas"]["BackendPermission"];
            backendPermissions?: {
                [key: string]: components["schemas"]["BackendPermission"];
            };
            disabled?: boolean;
        };
        UpdateUserRequest: {
            displayName?: string;
            role?: components["schemas"]["UserRole"];
            backendScope?: components["schemas"]["BackendScope"];
            defaultPermission?: components["schemas"]["BackendPermission"];
            backendPermissions?: {
                [key: string]: components["schemas"]["BackendPermission"];
            };
            disabled?: boolean;
        };
        AuditLogEntry: {
            /** Format: int64 */
            id: number;
            ts: string;
            actor: string;
            ip: string;
            action: string;
            backendId: string;
            target: string;
            result: string;
            detail: string;
        };
        BackendHealth: {
            id: string;
            name: string;
            kind: string;
            sourceVersion: string;
            managed: boolean;
            reachable: boolean;
            latencyMs: number;
            coreVersion?: string;
            mode?: string;
            syncStatus: string;
            revertedToBaseline?: boolean;
            autoRestoreOnRestart?: boolean;
            pendingChanges: boolean;
            profileCount: number;
            expiringSoonCount: number;
            refreshErrorCount: number;
            error?: string;
        };
        WebhookSettings: {
            enabled: boolean;
            /** @enum {string} */
            template: "generic" | "bark" | "telegram" | "feishu" | "discord";
            hasUrl: boolean;
            host?: string;
            hasSecret: boolean;
            onRefreshError: boolean;
            expireWarningDays: number;
            quotaWarningPercent: number;
        };
        WebhookSettingsInput: {
            enabled: boolean;
            /** @enum {string} */
            template: "generic" | "bark" | "telegram" | "feishu" | "discord";
            url?: string;
            secret?: string;
            clearSecret?: boolean;
            onRefreshError: boolean;
            expireWarningDays: number;
            quotaWarningPercent: number;
        };
        GeoIPStatus: {
            /** @enum {string} */
            source: "embedded" | "custom";
            countries: number;
            ipv4Ranges: number;
            ipv6Ranges: number;
            /** Format: int64 */
            sizeBytes: number;
            sha256: string;
            updatedAt?: string;
            ipv4Url?: string;
            ipv6Url?: string;
            defaultIpv4Url: string;
            defaultIpv6Url: string;
        };
        GeoIPUpdateInput: {
            ipv4Url?: string;
            ipv6Url?: string;
        };
        GeoIPUpload: {
            /** Format: binary */
            file: Blob;
        };
        GeoIPLookupResult: {
            ip: string;
            public: boolean;
            country?: string;
        };
        MetricsHistoryPoint: {
            /** Format: int64 */
            ts: number;
            /** Format: int64 */
            upBytes: number;
            /** Format: int64 */
            downBytes: number;
            /** Format: int64 */
            upChecks: number;
            /** Format: int64 */
            totalChecks: number;
            availability?: number;
        };
        ProxyPACDraft: {
            /** @description HTTP or SOCKS5 proxy URL with an explicit port and no credentials */
            proxy: string;
            /** @description The HTTP URL identifies the instance's mixed HTTP and SOCKS5 listener. An empty script uses the built-in default bypass rules for this listener. */
            mixedPort?: boolean;
            bypass: string[];
            /** @description Optional complete PAC script with a top-level FindProxyForURL function or a legacy function body. Supports %proxy_host% and %mixed-port% substitutions from the explicit proxy URL. */
            script: string;
        };
        ProxyPACDocument: {
            revision: string;
            draft: components["schemas"]["ProxyPACDraft"];
            defaultScripts: {
                mixed: string;
                http: string;
                socks5: string;
            };
            /** @description Present while a PAC URL is published */
            path?: string;
        };
        ProxyPACChange: {
            revision: string;
            draft: components["schemas"]["ProxyPACDraft"];
        };
        RuleHints: {
            groups: string[];
            ruleSets: string[];
            subRules: string[];
            proxyProviders: string[];
        };
        ProfileDocument: {
            text: string;
            revision: string;
        };
        Problem: {
            /** @description URI reference identifying the problem type (defaults to about:blank) */
            type: string;
            /** @description Short human-readable summary of the problem type */
            title: string;
            /** @description HTTP status code generated for this occurrence */
            status: number;
            /** @description Human-readable explanation specific to this occurrence */
            detail: string;
            /** @description Optional request ID or URI reference for this occurrence */
            instance?: string;
            /** @description Optional input field name associated with a validation failure */
            field?: string;
            /** @description Optional machine-readable error code */
            code?: string;
            source?: components["schemas"]["SourceFailure"];
            controller?: components["schemas"]["ControllerFailure"];
        };
        ControllerFailure: {
            /** @enum {string} */
            reason: "unreachable" | "authentication" | "not_found" | "probe_timeout" | "probe_failed" | "bad_response" | "upstream_http" | "source_changed";
            /** @description HTTP status actually received from the upstream controller; absent on transport failure */
            status?: number;
        };
        SourceFailure: {
            /** @enum {string} */
            reason: "fake_ip" | "private_address" | "dns" | "connect" | "timeout" | "tls" | "redirect" | "proxy" | "http_status" | "invalid_content" | "too_large" | "invalid_url";
            /** @description Hostname only; empty if no valid hostname */
            host: string;
            /** @description HTTP status received from the subscription server */
            status?: number;
        };
        SystemInfo: {
            osInfo: string;
            platform: string;
            arch: string;
            /** @enum {string} */
            runtimeMode: "container" | "native";
            /** Format: date-time */
            startedAt: string;
            version: string;
            backendCount: number;
            userCount?: number;
            /** Format: int64 */
            dbSizeBytes: number;
            /** Format: date-time */
            lastBackupAt?: string;
        };
        SystemBuildInfo: {
            version: string;
            commit: string;
            buildTime: string;
            buildType: string;
            platform: string;
            arch: string;
        };
        SystemReleaseAsset: {
            name: string;
            /** Format: int64 */
            size: number;
        };
        SystemReleaseInfo: {
            tagName: string;
            version: string;
            name: string;
            body: string;
            publishedAt: string;
            htmlUrl: string;
            assets: components["schemas"]["SystemReleaseAsset"][];
        };
        SystemUpdateInfo: {
            currentVersion: string;
            latestVersion: string;
            /** @enum {string} */
            channel: "stable" | "rc";
            hasUpdate: boolean;
            checkSucceeded: boolean;
            /** @enum {string} */
            deployment: "container" | "native" | "source";
            /** @enum {string} */
            updateMode: "in-app-binary" | "docker-compose" | "native-manual" | "source-manual";
            /** @enum {string} */
            restartMode: "automatic" | "manual";
            updateSupported: boolean;
            unsupportedReason?: string;
            unsupportedReasonCode?: string;
            unsupportedReasonEn?: string;
            unsupportedReasonParams?: {
                [key: string]: string;
            };
            releaseInfo?: components["schemas"]["SystemReleaseInfo"];
            cached: boolean;
            lastCheckedAt?: string;
            lastAttemptedAt?: string;
            warning?: string;
            warningCode?: string;
            warningEn?: string;
            warningParams?: {
                [key: string]: string;
            };
            build: components["schemas"]["SystemBuildInfo"];
        };
        SystemUpdateProgress: {
            /** Format: int64 */
            downloadedBytes: number;
            /** Format: int64 */
            totalBytes: number;
            percent: number;
        };
        SystemUpdateOperationError: {
            code: string;
            message: string;
            enMessage?: string;
            params?: {
                [key: string]: string;
            };
        };
        SystemUpdateOperation: {
            id: string;
            /** @enum {string} */
            action: "update" | "rollback";
            /** @enum {string} */
            status: "running" | "succeeded" | "failed";
            /** @enum {string} */
            stage: "checking" | "downloading" | "verifying" | "installing" | "restart-pending" | "completed";
            currentVersion: string;
            targetVersion?: string;
            progress?: components["schemas"]["SystemUpdateProgress"];
            startedAt: string;
            updatedAt: string;
            finishedAt?: string;
            needsRestart: boolean;
            error?: components["schemas"]["SystemUpdateOperationError"];
        };
        SystemRollbackVersion: {
            version: string;
            /** @enum {string} */
            source: "backup" | "image";
            createdAt?: string;
            /** Format: int64 */
            sizeBytes?: number;
            sha256?: string;
            dbSchemaVersion?: number;
            schemaCompatible?: boolean;
            /** @enum {string} */
            schemaCompatibility?: "compatible" | "incompatible" | "unknown";
        };
        SystemUpdateStatus: {
            operation?: components["schemas"]["SystemUpdateOperation"];
            rollbackVersions: components["schemas"]["SystemRollbackVersion"][];
        };
        SystemUpdateRollbackInput: {
            version: string;
        };
        SystemUpdateRestartResponse: {
            restarting: boolean;
        };
        Workspace: {
            suggestedUrl: string;
            trustedSourceHosts: string[];
            fakeIPHosts: string[];
        };
        Backend: {
            id: string;
            name: string;
            kind: string;
            managed: boolean;
            removable: boolean;
            /** @description Opt-in automatic restoration of the last confirmed publication when a managed core restarts cleanly back to its verified startup baseline. */
            autoRestoreOnRestart?: boolean;
            /** @description Opaque persistent identifier for the current address and credentials. Renaming a backend preserves it. */
            readonly sourceVersion: string;
        };
        BackendInput: {
            name: string;
            url: string;
            kind: string;
            secret?: string;
            /** @description Optional dae password-mode account */
            username?: string;
            /** @description Client-reachable mixed proxy host and port, with brackets around IPv6. An empty string clears the override. Omission keeps the saved address only while the controller URL, type and credentials are unchanged. */
            mixedProxyAddress?: string;
            /** @description Opt-in automatic restoration of the last confirmed publication when a managed Mihomo core restarts cleanly back to its verified startup baseline. */
            autoRestoreOnRestart?: boolean;
        };
        TunStatus: {
            /** @description Actual running state reported by this controller; absent/nonboolean tun.enable is not support. */
            enabled: boolean;
            /** @description This Mihomo controller returned editable TUN parameters. */
            settingsAvailable: boolean;
            /** @enum {string} */
            availability: "ready" | "blocked" | "unknown" | "unsupported";
            /** @description Safe explanation suitable for showing next to the switch. */
            message: string;
        };
        TunFields: {
            stack?: string;
            device?: string;
            mtu?: number;
            "dns-mode"?: string;
            "dns-hijack"?: string[];
            "auto-route"?: boolean;
            "auto-redirect"?: boolean;
            "strict-route"?: boolean;
            "auto-detect-interface"?: boolean;
            "route-exclude-address"?: string[];
        };
        TunSettings: {
            enabled: boolean;
            revision: string;
            fields: components["schemas"]["TunFields"];
        };
        /** @description Operation-specific controller document. An empty upstream body is returned as an empty JSON object. */
        CoreResponse: {
            [key: string]: unknown;
        } | {
            [key: string]: unknown;
        }[] | string | number | boolean;
        CoreRequest: {
            /** @enum {string} */
            op: "block" | "capabilities" | "close" | "closeAll" | "closeBatch" | "closeFiltered" | "config" | "connections" | "createNode" | "createProvider" | "createSource" | "datapath" | "delay" | "deleteDNS" | "deleteDNSName" | "deleteNode" | "deleteProvider" | "disableRules" | "dns" | "dnsCache" | "dnsLog" | "dnsRules" | "flow" | "flows" | "flushDNS" | "flushFakeIP" | "flushWeights" | "geo" | "group" | "groupDelay" | "groups" | "memory" | "memoryHistory" | "node" | "nodes" | "outbounds" | "patch" | "patchGroup" | "patchRuntime" | "probe" | "provider" | "providerDelay" | "providers" | "proxies" | "refreshProvider" | "refreshRuleProvider" | "reload" | "restart" | "resume" | "ruleProviders" | "rules" | "rulesSummary" | "runtime" | "runtimeSettings" | "saveSource" | "select" | "source" | "stats" | "suspend" | "testProvider" | "toggleRule" | "trace" | "trafficHistory" | "unfix" | "updateGeo" | "upgradeCore" | "upgradeUI" | "validate" | "version" | "weights";
            name?: string;
            member?: string;
            /** @description Native dae revision or SHA-256 for a conditional write */
            revision?: string;
            query?: {
                [key: string]: string;
            };
            body?: {
                [key: string]: unknown;
            };
        };
        ProxyModePatchResult: {
            /** @description Visible runtime configuration reported by the selected controller. Compare its mode with the requested value. */
            config: {
                [key: string]: unknown;
            };
            /** @description The controller confirmed the mode change but did not confirm closing all of its connections. */
            connectionCleanupFailed: boolean;
        };
        /** @description Clash-compatible connection record from a core snapshot (unknown fork-specific fields may also be present on the wire). */
        Connection: {
            id: string;
            metadata: {
                host?: string;
                destinationIP?: string;
                sourceIP?: string;
                destinationPort?: string;
                sourcePort?: string;
                network?: string;
                type?: string;
                process?: string;
                processPath?: string;
                smartBlock?: string;
                sniffHost?: string;
                inboundUser?: string;
                remoteDestination?: string;
                dnsMode?: string;
                /** @description Source regions reported by the core when available. */
                sourceGeoIP?: string[] | null;
                /** @description Destination regions reported by the core when available. */
                destinationGeoIP?: string[] | null;
                /** @description Proxy relay/node IP regions resolved offline when available. */
                relayGeoIP?: string[] | null;
                /** @description Legacy destination region supplied by some controllers. */
                geoip?: string;
            };
            chains?: string[];
            rule?: string;
            rulePayload?: string;
            start?: string;
            /** Format: int64 */
            upload?: number;
            /** Format: int64 */
            download?: number;
        };
        Snapshot: {
            connections: components["schemas"]["Connection"][] | null;
            /** Format: int64 */
            uploadTotal?: number;
            /** Format: int64 */
            downloadTotal?: number;
            /** Format: int64 */
            memory?: number;
        };
        RuleSource: {
            profile: string;
            revision: string;
            rules: string[];
        };
        SourceRuleChange: {
            profile: string;
            revision: string;
            index: number;
            original: string;
            /** @description Omit to delete. Empty replacement is not permitted. */
            replacement?: string;
        };
        /**
         * @description Mihomo rule keywords accepted by the single-rule editor.
         * @enum {string}
         */
        NativeRuleKind: "DOMAIN" | "DOMAIN-SUFFIX" | "DOMAIN-KEYWORD" | "DOMAIN-REGEX" | "DOMAIN-WILDCARD" | "GEOSITE" | "GEOIP" | "SRC-GEOIP" | "IP-ASN" | "SRC-IP-ASN" | "IP-CIDR" | "IP-CIDR6" | "SRC-IP-CIDR" | "IP-SUFFIX" | "SRC-IP-SUFFIX" | "SRC-PORT" | "DST-PORT" | "IN-PORT" | "DSCP" | "IN-USER" | "IN-NAME" | "IN-TYPE" | "PROCESS-NAME" | "PROCESS-PATH" | "PROCESS-NAME-REGEX" | "PROCESS-PATH-REGEX" | "PROCESS-NAME-WILDCARD" | "PROCESS-PATH-WILDCARD" | "REMATCH-NAME" | "RULE-SET" | "NETWORK" | "UID" | "SUB-RULE" | "MATCH" | "AND" | "OR" | "NOT";
        Rule: {
            index?: number;
            uuid?: string;
            type: string;
            proxy: string;
            payload?: string;
            size?: number;
            disabled?: boolean;
            extra?: {
                disabled?: boolean;
                /** Format: int64 */
                hitCount?: number;
                /** Format: int64 */
                missCount?: number;
                hitAt?: string;
                missAt?: string;
            };
        };
        ProxyNode: {
            name: string;
            type: string;
            now?: string;
            fixed?: string;
            testUrl?: string;
            icon?: string;
            all?: string[];
            history?: {
                delay: number;
                time: string;
            }[];
            extra?: {
                [key: string]: {
                    history?: {
                        delay: number;
                        time: string;
                    }[];
                };
            };
            alive?: boolean;
            udp?: boolean;
            xudp?: boolean;
            tfo?: boolean;
            mptcp?: boolean;
            smux?: boolean;
            hidden?: boolean;
            "dialer-proxy"?: string;
            /** @description Source reported by the controller for this outbound */
            "provider-name"?: string;
        };
        Provider: {
            name: string;
            vehicleType?: string;
            behavior?: string;
            testUrl?: string;
            type?: string;
            updatedAt?: string;
            proxies?: components["schemas"]["ProxyNode"][];
            ruleCount?: number;
            subscriptionInfo?: {
                /** Format: int64 */
                Upload?: number;
                /** Format: int64 */
                Download?: number;
                /** Format: int64 */
                Total?: number;
                /** Format: int64 */
                Expire?: number;
            };
        };
        ProfileInput: {
            name: string;
            content: string;
            url: string;
            /** @description Refresh interval in minutes; zero disables for legacy data */
            interval: number;
            override: string;
            desc?: string;
            option?: components["schemas"]["ProfileOptions"];
            script?: string;
            sequences?: {
                [key: string]: components["schemas"]["Sequence"];
            };
            dnsOverride?: components["schemas"]["DNSOverride"];
            /** @description Server-owned fingerprint of the confirmed provider DNS policy */
            dnsConfirmation?: string;
            /** @description Server-generated revision token for optimistic concurrency control */
            revision?: string;
            /** @description When true, preserve server-stored YAML content and enhancements while updating metadata only */
            preserveContent?: boolean;
        };
        DNSOverride: {
            enabled: boolean;
            content: string;
        };
        ProfileSettings: {
            profileId: string;
            profileName: string;
            version: string;
            dns: components["schemas"]["DNSOverride"];
            dnsNeedsConfirmation: boolean;
            dnsPolicyChanged: boolean;
            /** @description Instance-wide override. Absent follows the profile and baseline. */
            unifiedDelay?: boolean;
        };
        ProfileSettingsChange: {
            version: string;
            dns?: components["schemas"]["DNSOverride"];
            /** @description Explicit user confirmation for the protected provider DNS policy at this version */
            confirmDnsPolicy?: boolean;
            /** @enum {string} */
            unifiedDelay?: "inherit" | "enabled" | "disabled";
        };
        Sequence: {
            prepend: unknown[];
            append: unknown[];
            delete: string[];
        };
        WebdavSettings: {
            url: string;
            username: string;
            password?: string;
        };
        BackupInfo: {
            id: string;
            time: string;
            size: number;
            /** @description Restore only the subscription library and global enhancements; keep host and panel preferences. */
            profilesOnly?: boolean;
        };
        Archive: {
            format: string;
            profiles: {
                [key: string]: components["schemas"]["ProfileInput"];
            };
            settings: components["schemas"]["Preferences"];
            enhancements: components["schemas"]["Enhancements"];
            state: components["schemas"]["State"];
        };
        ProfileOptions: {
            user_agent?: string;
            timeout_seconds?: number;
            with_proxy?: boolean;
            self_proxy?: boolean;
            danger_accept_invalid_certs?: boolean;
            allow_auto_update?: boolean;
        };
        Enhancements: {
            merge: string;
            script: string;
            readonly unifiedDelay?: boolean;
        };
        ScriptEntry: {
            level: string;
            message: string;
        };
        UnlockItem: {
            name: string;
            status: string;
            region?: string | null;
            check_time?: string | null;
        };
        IpInfo: {
            ip: string;
            country_code?: string;
            country?: string;
            region?: string;
            city?: string;
            organization?: string;
            asn?: number;
            asn_organization?: string;
            longitude?: number | null;
            latitude?: number | null;
            timezone?: string;
        };
        Profile: {
            id: string;
            name: string;
            nodes: string[];
            groups: string[];
            remote: boolean;
            updated: string;
            /**
             * Format: date-time
             * @description Earliest scheduled refresh, including retries; absent for local or disabled profiles
             */
            nextUpdate?: string;
            interval: number;
            status: string;
            desc?: string;
            host?: string;
            /** @description HTTP(S) homepage advertised by this subscription, not its private download URL */
            home?: string;
            autoUpdate?: boolean;
            usage?: {
                [key: string]: number;
            };
        };
        Hop: {
            profile: string;
            node: string;
        };
        Activation: {
            expectedVersion: string;
            profile: string;
            group: string;
            hops: components["schemas"]["Hop"][];
        };
        State: {
            version: string;
            /** @description never-applied, in-sync, drifted, or unknown */
            syncStatus: string;
            hasBaseline?: boolean;
            /** @description True when syncStatus is drifted solely because the core reverted cleanly to its verified startup baseline and the last confirmed publication can be restored safely. */
            revertedToBaseline?: boolean;
            pendingChanges?: boolean;
            /**
             * @description Override mode of the last confirmed publication when known.
             * @enum {string}
             */
            publishedUnifiedDelay?: "inherit" | "enabled" | "disabled";
            profile: string;
            group: string;
            hops: components["schemas"]["Hop"][];
            previous: string;
            applied: string;
        };
        Revision: {
            id: string;
            time: string;
            profile: string;
            group: string;
        };
        PublicationDiffSummary: {
            addedLines: number;
            removedLines: number;
            proxiesDelta: number;
            groupsDelta: number;
            rulesDelta: number;
            dnsChanged: boolean;
            unifiedDelayChanged: boolean;
        };
        PublicationPreview: {
            currentYaml: string;
            candidateYaml: string;
            unifiedDiff: string;
            truncated: boolean;
            summary: components["schemas"]["PublicationDiffSummary"];
        };
        Preferences: {
            enable_auto_backup_schedule?: boolean;
            auto_backup_interval_hours?: number;
            auto_backup_on_change?: boolean;
            test_list?: {
                uid: string;
                name: string;
                icon: string;
                url: string;
            }[];
            menuOrder?: string[];
            settingsMenuOrder?: ("system" | "clash" | "basics" | "advanced")[];
            hiddenSettingsItems?: string[];
            /** @enum {string} */
            menu_icon?: "monochrome" | "colorful" | "disable";
            collapse_navbar?: boolean;
            /** @enum {string} */
            notice_position?: "top-right" | "top-left" | "bottom-right" | "bottom-left";
            pause_render_traffic_stats_on_blur?: boolean;
            traffic_graph?: boolean;
            enable_memory_usage?: boolean;
            profileOrder?: string[];
            homeCards?: {
                [key: string]: boolean | null;
            };
            /** @enum {string} */
            theme?: "light" | "dark" | "system";
            /** @enum {string} */
            skin?: "flow" | "classic";
            /** @enum {string} */
            language?: "zh-CN" | "en-US";
            start_page?: string;
            env_type?: string;
            testUrl?: string;
            testTimeout?: number;
            enable_auto_delay_detection?: boolean;
            auto_delay_detection_interval_minutes?: number;
            proxy_layout_column?: number;
            /** @enum {string} */
            proxy_group_tools_position?: "left" | "right";
            auto_close_connection?: boolean;
            /** @description Close all connections on the selected controller after a confirmed proxy mode change. Defaults to false when absent. */
            auto_close_connection_on_mode_change?: boolean;
            enable_hover_jump_navigator?: boolean;
            hover_jump_navigator_delay?: number;
            enable_group_icon?: boolean;
            twoColumnProxyGroup?: boolean;
            groupProxiesByProvider?: boolean;
            proxyGroupIcons?: {
                [key: string]: {
                    [key: string]: string | null;
                };
            };
            proxyGroupIconMargin?: number;
            proxyGroupIconSize?: number;
            groupTestUrlsByScope?: {
                [key: string]: {
                    [key: string]: string | null;
                };
            };
            logLimit?: number;
            folders?: {
                [key: string]: string[] | null;
            };
            groupTestUrls?: {
                [key: string]: string | null;
            };
            sourceLabels?: {
                [key: string]: {
                    [key: string]: string | null;
                };
            };
            ruleOptions?: {
                disconnect?: boolean;
                details?: boolean;
                node?: boolean;
                delay?: boolean;
                cards?: boolean;
            };
            tileOrder?: ("UPLOAD" | "DOWNLOAD" | "CONNECTIONS" | "UPLOADED" | "DOWNLOADED" | "MEMORY")[];
            hiddenTiles?: ("UPLOAD" | "DOWNLOAD" | "CONNECTIONS" | "UPLOADED" | "DOWNLOADED" | "MEMORY")[];
            shortcuts?: boolean;
            keyboardShortcuts?: {
                [key: string]: string | null;
            };
            swipeInPages?: boolean;
            swipeInTabs?: boolean;
            manageHiddenGroup?: boolean;
            hiddenGroupMap?: {
                [key: string]: {
                    [key: string]: boolean | null;
                };
            };
            /** @enum {string} */
            proxySearchMode?: "group" | "global";
            /** @enum {string} */
            proxyProviderSearchMode?: "group" | "global";
            hideUnavailableProxies?: boolean;
            /** @enum {string} */
            proxySort?: "original" | "name" | "delay";
            /** @enum {string} */
            proxyTestMode?: "core" | "panel";
            shortcutPaths?: string[];
            maintenance?: boolean;
            /** @enum {string} */
            font?: "system" | "sans" | "serif" | "mono" | "custom";
            font_family?: string;
            accent?: string | null;
            secondary_color?: string | null;
            primary_text?: string | null;
            secondary_text?: string | null;
            info_color?: string | null;
            warning_color?: string | null;
            error_color?: string | null;
            success_color?: string | null;
        } & {
            [key: string]: unknown;
        };
        GroupIconUpload: {
            edit: components["schemas"]["GroupIconEdit"];
            /**
             * Format: binary
             * @description PNG, JPEG, GIF, WebP or SVG up to 32 KiB
             */
            file: Blob;
        };
        /** @description JSON form part with the exact group name and preference changes. */
        GroupIconEdit: {
            /** @description Hoprism backend ID */
            backendId: string;
            /** @description Exact policy group name */
            group: string;
            settings: components["schemas"]["Preferences"];
        };
        BootstrapResponse: {
            session: components["schemas"]["AuthSession"];
            preferences?: components["schemas"]["Preferences"];
            backends?: components["schemas"]["Backend"][];
        };
        RuleHitStat: {
            index: number;
            type: string;
            payload: string;
            proxy: string;
            /** Format: int64 */
            count: number;
        };
        RulesSummary: {
            rulesCount: number;
            measuredHit: number;
            /** Format: int64 */
            totalHit: number;
            topHit: components["schemas"]["RuleHitStat"][];
            measuredMiss: number;
            /** Format: int64 */
            totalMiss: number;
            topMiss: components["schemas"]["RuleHitStat"][];
        };
        BatchDelayTarget: {
            key: string;
            name: string;
            provider?: string;
        };
        BatchDelayRequest: {
            url: string;
            timeout: number;
            targets: components["schemas"]["BatchDelayTarget"][];
        };
        BatchDelayResult: {
            delay?: number;
            error?: string;
            timeout?: boolean;
        };
        BatchDelayChunk: {
            results: {
                [key: string]: components["schemas"]["BatchDelayResult"];
            };
        };
    };
    responses: {
        /** @description Success */
        Done: {
            headers: {
                [name: string]: unknown;
            };
            content?: never;
        };
        /** @description Operation failed */
        Error: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
    };
    parameters: {
        /** @description Opaque version returned by GET state for this instance */
        ExpectedRevision: string;
        Backend: string;
        /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
        RequiredSource: string;
        /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
        ExpectedSource: string;
        Id: string;
        /** @description Optional passphrase to encrypt exported snapshots or decrypt uploaded .hprm snapshots. */
        SnapshotPassphrase: string;
    };
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    ReadMetrics: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Prometheus exposition format */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/plain": string;
                };
            };
            default: components["responses"]["Error"];
        };
    };
    HealthCheck: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Liveness status for container healthchecks */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        status: string;
                    };
                };
            };
        };
    };
    Bootstrap: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Initial session */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BootstrapResponse"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    AuthSession: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Current initialization and authentication session state */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AuthSession"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    AuthSetup: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["AuthSetupRequest"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    AuthLogin: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["AuthLoginRequest"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    AuthLogout: {
        parameters: {
            query?: {
                all?: boolean;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    UpdateOwnProfile: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    displayName: string;
                };
            };
        };
        responses: {
            /** @description Updated user profile */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SessionUser"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ChangeOwnPassword: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    currentPassword: string;
                    newPassword: string;
                };
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ListUsers: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description All panel users and controller permissions */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UserRecord"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    CreateUser: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CreateUserRequest"];
            };
        };
        responses: {
            /** @description Created user */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UserRecord"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    DeleteUser: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    UpdateUser: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UpdateUserRequest"];
            };
        };
        responses: {
            /** @description Updated user */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UserRecord"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ResetUserPassword: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    password: string;
                };
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    RevokeUserSessions: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ListAuditLogs: {
        parameters: {
            query?: {
                backendId?: string;
                action?: string;
                result?: "ok" | "error" | "denied" | "rate_limited" | "failed" | "up-to-date";
                limit?: number;
                beforeId?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Recent operator audit log entries */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AuditLogEntry"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Webhook notification settings (URL and secret are never echoed) */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WebhookSettings"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    SaveWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["WebhookSettingsInput"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    TestWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": {
                    message?: string;
                };
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ReadGeoIPStatus: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Active offline GeoIP database status and source metadata */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GeoIPStatus"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ResetGeoIP: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Restore the embedded offline GeoIP database and return its status */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GeoIPStatus"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    UpdateGeoIP: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["GeoIPUpdateInput"];
            };
        };
        responses: {
            /** @description Updated offline GeoIP database status */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GeoIPStatus"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    UploadGeoIP: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "multipart/form-data": components["schemas"]["GeoIPUpload"];
            };
        };
        responses: {
            /** @description Uploaded offline GeoIP database status */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GeoIPStatus"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    LookupGeoIP: {
        parameters: {
            query: {
                ip: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Country lookup result against the active offline GeoIP database */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["GeoIPLookupResult"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadMetricsHistory: {
        parameters: {
            query?: {
                range?: "24h" | "7d" | "30d";
            };
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Low-frequency traffic and availability history */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MetricsHistoryPoint"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadSystemInfo: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Hoprism server host environment, runtime mode, authentication mode, uptime anchor, and panel version */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SystemInfo"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    CheckSystemUpdate: {
        parameters: {
            query?: {
                force?: boolean;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Current panel build metadata, self-update capability, and latest GitHub release comparison */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SystemUpdateInfo"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    StartSystemUpdate: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Active or newly started in-app self-update operation status */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SystemUpdateStatus"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadSystemUpdateStatus: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Current self-update operation snapshot and available local rollback versions */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SystemUpdateStatus"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    RestartSystemForUpdate: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Restart acknowledged for staged self-update or rollback */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SystemUpdateRestartResponse"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    RollbackSystemUpdate: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SystemUpdateRollbackInput"];
            };
        };
        responses: {
            /** @description Staged rollback operation awaiting restart */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SystemUpdateStatus"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadWorkspace: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deployment capability and editable source policy */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Workspace"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    SaveSourcePolicy: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    trustedSourceHosts: string[];
                };
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    AllowFakeIPHost: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Exact DNS hostname; never a URL or IP address */
                host: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Allow verified HTTPS subscription downloads for this hostname on Fake-IP only */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            default: components["responses"]["Error"];
        };
    };
    RevokeFakeIPHost: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Exact DNS hostname; never a URL or IP address */
                host: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Remove this hostname permission */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            default: components["responses"]["Error"];
        };
    };
    BackendsOverview: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Per-backend health summary */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackendHealth"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ProbeBackend: {
        parameters: {
            query?: {
                /** @description Reuse credentials only for the same saved destination */
                id?: string;
            };
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["BackendInput"];
            };
        };
        responses: {
            /** @description Verified version (does not save) */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        version: string;
                    };
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ListBackends: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Configured controllers */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Backend"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    AddBackend: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BackendInput"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    DescribeBackend: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Editable connection details; credentials omitted */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackendInput"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    EditBackend: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BackendInput"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    DeleteBackend: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    MediaItems: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Supported checks; does not access the internet */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UnlockItem"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    MediaCheck: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                };
            };
        };
        responses: {
            /** @description Result through the selected kernel */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UnlockItem"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    BackendIpInfo: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Exit IP and geolocation via the selected kernel proxy */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IpInfo"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    BatchDelays: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BatchDelayRequest"];
            };
        };
        responses: {
            /** @description Streamed NDJSON chunks of BatchDelayChunk objects */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/x-ndjson": string;
                    "application/json": components["schemas"]["BatchDelayChunk"];
                };
            };
            /** @description A changed or removed source returns controller.reason source_changed. */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": components["schemas"]["Problem"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    CoreOperation: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CoreRequest"];
            };
        };
        responses: {
            /** @description Native controller JSON response. A compatible mode patch returns ProxyModePatchResult. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CoreResponse"];
                };
            };
            /** @description A changed or removed source returns controller.reason source_changed. Other conflicts retain their own reason. */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": components["schemas"]["Problem"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ClearBackendLogs: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            /** @description A changed or removed source returns controller.reason source_changed. */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": components["schemas"]["Problem"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    Stream: {
        parameters: {
            query?: {
                /** @description Optional expected sourceVersion from the backend inventory */
                sourceVersion?: string;
                /** @description When true on logs, replays buffered history as chunked replay frames and enriches live frames with seq and time. */
                replay?: boolean;
                /** @description Log ring identifier returned in replay and live frames. A different ring invalidates the sequence cursor. */
                ringId?: string;
                /** @description Optional sequence cursor; only replays log entries with seq > since. */
                since?: number;
                /** @description Optional maximum number of buffered log entries to replay. */
                limit?: number;
                /** @description When true on connections, emits lightweight aggregate frames (uploadTotal, downloadTotal, connectionCount) instead of the full connection list. */
                summary?: boolean;
                /** @description Optional connections stream mode. When delta, emits an initial snapshot followed by incremental delta frames. */
                mode?: "full" | "delta";
            };
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                topic: "traffic" | "memory" | "connections" | "logs" | "events";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Native JSON frames. A versioned client receives WebSocket close code 4009 when its controller source changes or disappears. A temporary upstream disconnect after the handshake uses 1013. */
            101: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description The Mihomo log stream could not establish its upstream connection before upgrading the browser socket. */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            default: components["responses"]["Error"];
        };
    };
    ConvertNodeLinks: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    content: string;
                };
            };
        };
        responses: {
            /** @description Parsed by mihomo */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    }[];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadWebdav: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Password is never returned */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WebdavSettings"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    SaveWebdav: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["WebdavSettings"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ClearWebdav: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    RemoteBackups: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Remote backup history */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupInfo"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    UploadBackup: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Uploaded */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupInfo"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    RestoreRemote: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    DeleteRemote: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ListPanelSnapshots: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Complete Hoprism database snapshots in the backup directory */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupInfo"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    MakePanelSnapshot: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional passphrase to encrypt exported snapshots or decrypt uploaded .hprm snapshots. */
                "X-Hoprism-Snapshot-Passphrase"?: components["parameters"]["SnapshotPassphrase"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/octet-stream": Blob;
            };
        };
        responses: {
            /** @description Verified snapshot */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupInfo"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ExportPanelSnapshot: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional passphrase to encrypt exported snapshots or decrypt uploaded .hprm snapshots. */
                "X-Hoprism-Snapshot-Passphrase"?: components["parameters"]["SnapshotPassphrase"];
            };
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sensitive installation backup including credentials (optionally passphrase-encrypted) */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": Blob;
                };
            };
            default: components["responses"]["Error"];
        };
    };
    DeletePanelSnapshot: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    RestorePanelSnapshot: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ListBackups: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Local backups */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupInfo"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    MakeBackup: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["Archive"];
            };
        };
        responses: {
            /** @description Created */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupInfo"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ExportBackup: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Portable settings and subscriptions; excludes controller and dashboard credentials */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Archive"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    DeleteBackup: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ImportVergeBackup: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/zip": Blob;
            };
        };
        responses: {
            /** @description Stored subscription library */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupInfo"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ExportVergeBackup: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Verge subscription library */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/zip": Blob;
                };
            };
            default: components["responses"]["Error"];
        };
    };
    RestoreBackup: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ListProfiles: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Saved profiles */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Profile"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ImportProfile: {
        parameters: {
            query?: {
                /** @description Download route for this import only; not saved as an update preference */
                via?: "configured" | "core";
            };
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProfileInput"];
            };
        };
        responses: {
            /** @description Saved draft */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Profile"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadProfile: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Editable source (sensitive) */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProfileInput"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    EditProfile: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProfileInput"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    DeleteProfile: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    RefreshProfile: {
        parameters: {
            query?: {
                via?: "configured" | "direct" | "core";
            };
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    DeleteProfiles: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": string[];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    OrderProfiles: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": string[];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    RuleHints: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Names from the normalized profile after all enhancements */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RuleHints"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadDocument: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                kind: "profile" | "global";
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Editable text and content revision */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProfileDocument"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    SaveDocument: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                kind: "profile" | "global";
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProfileDocument"];
            };
        };
        responses: {
            /** @description Saved text and new revision */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProfileDocument"];
                };
            };
            409: components["responses"]["Error"];
            default: components["responses"]["Error"];
        };
    };
    ReadEnhancements: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Global profile transformations */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Enhancements"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    SaveEnhancements: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Enhancements"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ScriptConsole: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Last applied global script output for the active profile */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ScriptEntry"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadProfileSettings: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Local instance override and active profile DNS draft */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProfileSettings"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    SaveProfileSettings: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProfileSettingsChange"];
            };
        };
        responses: {
            /** @description Saved draft */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProfileSettings"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadTun: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Observed state */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TunStatus"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    SetTun: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    enable: boolean;
                };
            };
        };
        responses: {
            /** @description Verified state */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TunStatus"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadTunSettings: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Editable runtime TUN fields */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TunSettings"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    EditTunSettings: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    revision: string;
                    changes: components["schemas"]["TunFields"];
                };
            };
        };
        responses: {
            /** @description Confirmed runtime TUN settings */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TunSettings"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadProxyPAC: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Instance PAC settings and published URL path */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProxyPACDocument"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    PublishProxyPAC: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProxyPACChange"];
            };
        };
        responses: {
            /** @description Published PAC settings */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProxyPACDocument"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    RevokeProxyPAC: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
                /** @description Opaque version returned by GET state for this instance */
                "X-Hoprism-Revision": components["parameters"]["ExpectedRevision"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description PAC settings after revocation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProxyPACDocument"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    PreviewProxyPAC: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProxyPACDraft"];
            };
        };
        responses: {
            /** @description Generated PAC source */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        text: string;
                    };
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ServeProxyPAC: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                backend: components["parameters"]["Backend"];
                token: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description PAC script */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/x-ns-proxy-autoconfig": string;
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ProxyGroupOrder: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Proxy group order from the controller or a matching configuration source. An empty list means the order is unavailable. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": string[];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ExportMihomo: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sensitive standalone Mihomo configuration */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/yaml": string;
                };
            };
            default: components["responses"]["Error"];
        };
    };
    RuntimeProfile: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Verified YAML may contain outbound and provider credentials. Without a registered or published document only public runtime settings are returned. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": string | {
                        runtime: {
                            [key: string]: unknown;
                        };
                    };
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadRuleSource: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Ordered rules from an editable active local profile, never the rest of the subscription */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RuleSource"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ChangeSourceRule: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SourceRuleChange"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    SaveBaseline: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
                /** @description Opaque version returned by GET state for this instance */
                "X-Hoprism-Revision": components["parameters"]["ExpectedRevision"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    content: string;
                };
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    ReadState: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Last committed activation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["State"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    Activate: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Activation"];
            };
        };
        responses: {
            /** @description Verified activation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["State"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    PreviewActivation: {
        parameters: {
            query?: {
                /** @description When true, omits currentYaml and candidateYaml to return only the unified diff and summary. */
                omitFullYaml?: boolean;
            };
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Activation"];
            };
        };
        responses: {
            /** @description Redacted configuration diff preview */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PublicationPreview"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    RestorePublished: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
                /** @description Opaque version returned by GET state for this instance */
                "X-Hoprism-Revision": components["parameters"]["ExpectedRevision"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Verified restoration */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["State"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    Revisions: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional expected sourceVersion. A changed or removed source returns HTTP 409 with controller.reason source_changed. */
                "X-Hoprism-Source"?: components["parameters"]["ExpectedSource"];
            };
            path: {
                backend: components["parameters"]["Backend"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Restorable versions */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Revision"][];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    RestoreRevision: {
        parameters: {
            query?: never;
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
                /** @description Opaque version returned by GET state for this instance */
                "X-Hoprism-Revision": components["parameters"]["ExpectedRevision"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    PreviewRevision: {
        parameters: {
            query?: {
                /** @description When true, omits currentYaml and candidateYaml to return only the unified diff and summary. */
                omitFullYaml?: boolean;
            };
            header: {
                /** @description The selected backend's sourceVersion. Missing values return 428 and stale values return 409. */
                "X-Hoprism-Source": components["parameters"]["RequiredSource"];
                /** @description Opaque version returned by GET state for this instance */
                "X-Hoprism-Revision": components["parameters"]["ExpectedRevision"];
            };
            path: {
                backend: components["parameters"]["Backend"];
                id: components["parameters"]["Id"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Redacted configuration diff preview */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PublicationPreview"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    ReadSettings: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Shared dashboard preferences */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Preferences"];
                };
            };
            default: components["responses"]["Error"];
        };
    };
    WriteSettings: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Preferences"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    UpdateSettings: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Preferences"];
                "multipart/form-data": components["schemas"]["GroupIconUpload"];
            };
        };
        responses: {
            204: components["responses"]["Done"];
            default: components["responses"]["Error"];
        };
    };
    GetGroupIcon: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                digest: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Original image bytes identified by SHA-256. */
            200: {
                headers: {
                    ETag?: string;
                    "Cache-Control"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "image/*": Blob;
                };
            };
            /** @description The cached image matches. */
            304: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            default: components["responses"]["Error"];
        };
    };
}
