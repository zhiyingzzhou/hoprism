import { tr } from "@/i18n/messages";
import { api, type Backend, value } from "@/lib/api";
import { sourceRequest } from "@/lib/backend-sources";
import type { ProfileDialogRequest } from "./ProfileDialog";
import { DocumentPreview } from "./ProfileDialogSkeleton";

export function runtimeProfileDialog(backend: Backend, close: () => void): ProfileDialogRequest {
  const title = tr("cfg.runtimeProfileTitle");
  const description = tr("cfg.runtimeProfileDesc");
  return {
    layout: "document",
    title,
    preview: (state) => <DocumentPreview {...state} description={description} readOnly />,
    load: async (signal) => {
      const [initial, { ProfileEditor }] = await Promise.all([
        value(
          api.GET("/backends/{backend}/runtime-profile", { ...sourceRequest(backend), signal }),
        ),
        import("./ProfileDialogs"),
      ]);
      return <ProfileEditor spec={{ title, initial, description }} close={close} />;
    },
  };
}
