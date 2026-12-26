import { createContext, useContext, useState } from "react";
import { DialogFrame } from "@/components/ui/Dialog";
import { cn } from "@/lib/utils";
import { type DialogRequest, ReadDialog } from "./ReadDialog";

type Activity = "edit" | "save" | null;
export type ProfileDialogRequest = DialogRequest & {
  layout: "form" | "sequence" | "document" | "runtime" | "qr";
};
const Controls = createContext<{
  activity: Activity;
  setActivity: (next: Activity) => void;
  advanced: boolean;
  setAdvanced: (next: boolean) => void;
  expanded: boolean;
  setExpanded: (next: boolean) => void;
} | null>(null);

export function useProfileDialog() {
  const controls = useContext(Controls);
  if (!controls) throw Error("Profile editor requires a profile dialog");
  return controls;
}

export function ProfileDialog({
  request,
  close,
}: {
  request: ProfileDialogRequest;
  close: () => void;
}) {
  const [activity, setActivity] = useState<Activity>(null);
  const [expanded, setExpanded] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const isRuntime = request.layout === "runtime";
  const isDoc = request.layout === "document" || isRuntime;
  const isSeq = request.layout === "sequence";
  const isQr = request.layout === "qr";

  return (
    <DialogFrame
      open
      onClose={() => {
        if (!activity) close();
      }}
      height={request.layout === "form" && !expanded ? "workspace" : undefined}
      sheet={!expanded}
      size={expanded ? "fullscreen" : isRuntime ? "lg" : "md"}
      showCloseButton={isQr}
      onInteractOutside={(event) => {
        if (isDoc || advanced) event.preventDefault();
      }}
      className={cn(
        "flex flex-col gap-3 overflow-hidden",
        !expanded &&
          (isRuntime
            ? "document-sheet h-[40rem] md:h-[32rem]"
            : isDoc
              ? "document-sheet w-[min(1024px,calc(100vw-24px))] h-[min(calc(60dvh+196px),90dvh)] max-w-none sm:max-w-none"
              : isSeq
                ? "w-[min(1280px,calc(100vw-24px))] h-[min(88dvh,52rem)] max-w-none sm:max-w-none"
                : isQr
                  ? "sm:max-w-xs"
                  : "overflow-hidden sm:max-w-2xl max-h-[min(88dvh,46rem)]"),
      )}
    >
      <Controls.Provider
        value={{
          activity,
          setActivity,
          expanded,
          setExpanded,
          advanced,
          setAdvanced,
        }}
      >
        <ReadDialog request={request} close={close} />
      </Controls.Provider>
    </DialogFrame>
  );
}
