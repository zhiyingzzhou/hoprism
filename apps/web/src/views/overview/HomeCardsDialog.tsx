import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import {
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { updatePreferences } from "@/lib/queries/settings";

const labelKeys = {
  profile: "home.cardsDialog.profile",
  proxy: "home.cardsDialog.proxy",
  network: "home.cardsDialog.network",
  mode: "home.cardsDialog.mode",
  traffic: "home.cardsDialog.traffic",
  test: "home.cardsDialog.test",
  ip: "home.cardsDialog.ip",
  clashinfo: "home.cardsDialog.clashinfo",
  systeminfo: "home.cardsDialog.systeminfo",
  history: "home.cardsDialog.history",
  fleet: "home.cardsDialog.fleet",
} as const;

export function HomeCardsDialog({
  flags,
  onOpenChange,
  open,
  pending,
  save,
  setFlags,
  visible,
}: {
  flags: Record<string, boolean>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  pending: boolean;
  save: (job: { run: () => Promise<unknown>; keys?: string[] }) => void;
  setFlags: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  visible: (key: string) => boolean;
}) {
  const { t } = useI18n();
  return (
    <DialogFrame
      open={open}
      onClose={() => onOpenChange(false)}
      sheet={false}
      showCloseButton={false}
      size="sm"
    >
      <DialogHeader>
        <DialogTitle>{t("home.settingsButton")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("home.cardsDialog.description")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 py-1">
        {Object.entries(labelKeys).map(([key, labelKey]) => (
          <label
            key={key}
            className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground"
          >
            <Checkbox
              checked={flags[key] ?? visible(key)}
              onCheckedChange={(checked) =>
                setFlags((previous) => ({ ...previous, [key]: checked === true }))
              }
            />
            <span>{t(labelKey)}</span>
          </label>
        ))}
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
          {t("home.cardsDialog.cancel")}
        </Button>
        <Button
          type="button"
          disabled={pending}
          onClick={() =>
            save({
              run: async () => {
                await updatePreferences({ homeCards: flags });
                onOpenChange(false);
              },
              keys: [],
            })
          }
        >
          {t("home.cardsDialog.save")}
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
