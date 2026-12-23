import { Code, LayoutGrid, X } from "lucide-react";
import { useId, useState } from "react";
import { Field } from "@/components/panel/Field";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { useI18n } from "@/i18n";

export const splitTunList = (text: string) =>
  text
    .split(/[,;\r\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);

export function TunExcludedRoutes({
  value,
  disabled,
  invalid,
  onChange,
}: {
  value: string;
  disabled: boolean;
  invalid: boolean;
  onChange: (next: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [advanced, setAdvanced] = useState(false);
  const [entry, setEntry] = useState("");
  const items = splitTunList(value);
  const nextMode = advanced ? t("cfg.modeVisual") : t("cfg.modeAdvanced");
  function add() {
    const additional = splitTunList(entry);
    if (!additional.length) return;
    onChange([...items, ...additional].join(", "));
    setEntry("");
  }
  return (
    <Field
      name="route-exclude-address"
      layout="stacked"
      className="py-2"
      label={t("tun.excludedRoutes")}
      labelAction={
        <IconBtn className="ml-auto" bare label={nextMode} onClick={() => setAdvanced(!advanced)}>
          {advanced ? <LayoutGrid /> : <Code />}
        </IconBtn>
      }
      error={invalid ? t("tun.invalidCidr") : undefined}
    >
      {advanced ? (
        <Textarea
          id={id}
          disabled={disabled}
          spellCheck={false}
          dir="ltr"
          rows={3}
          value={value}
          aria-describedby={`${id}-hint`}
          placeholder="192.168.0.0/16"
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            {items.length ? (
              (() => {
                const seen = new Map<string, number>();
                return items.map((item, pos) => {
                  const count = (seen.get(item) ?? 0) + 1;
                  seen.set(item, count);
                  return (
                    <Tag
                      key={count === 1 ? item : `${item}#${count}`}
                      tone="soft"
                      className="max-w-full"
                    >
                      <span className="truncate">{item}</span>
                      <IconBtn
                        bare
                        size="inline"
                        className="size-6"
                        label={t("tun.deleteRouteAria", { item })}
                        disabled={disabled}
                        onClick={() =>
                          onChange(items.filter((_, position) => position !== pos).join(", "))
                        }
                      >
                        <X />
                      </IconBtn>
                    </Tag>
                  );
                });
              })()
            ) : (
              <span className="text-sm text-muted-foreground">{t("tun.emptyRoutes")}</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Input
              id={id}
              disabled={disabled}
              spellCheck={false}
              dir="ltr"
              value={entry}
              placeholder="192.168.0.0/16"
              aria-describedby={`${id}-hint`}
              onChange={(event) => setEntry(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  add();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled || !entry.trim()}
              onClick={add}
            >
              {t("tun.addRoute")}
            </Button>
          </div>
        </>
      )}
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {t("tun.cidrHint")}
      </p>
    </Field>
  );
}
