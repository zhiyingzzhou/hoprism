import { type ComponentProps, type ComponentType, useEffect, useState } from "react";
import { type TranslationKey, useI18n } from "@/i18n";
import { LoadingSkeleton, SkeletonBlock } from "./LoadingSkeleton";
import { PageLoader, reportRenderError } from "./PageLoader";
import { DialogBusyContext, DialogFrame, FormDialogContent } from "./ui/Dialog";

type Frame = ComponentProps<typeof DialogFrame>;
type Props = { close: () => void };
type Module<P> = { default: ComponentType<P> };
type Options<P> = Pick<Frame, "height" | "compact" | "showCloseButton" | "className"> & {
  title: TranslationKey | ((props: P) => TranslationKey);
};

export function lazyDialog<P extends Props>(load: () => Promise<Module<P>>, options: Options<P>) {
  let cached: Module<P> | undefined;
  const resolve = async () => {
    cached = await load();
    return cached;
  };
  return (props: P & Pick<Frame, "returnFocusTo">) => (
    <LazyDialog options={options} props={props} initial={cached} resolve={resolve} />
  );
}

// Only the contents wait for the module. Keep the portal and focus scope
// mounted, even if the import fails or the user cancels while loading.
function LazyDialog<P extends Props>({
  options: { title, ...frame },
  props,
  initial,
  resolve,
}: {
  options: Options<P>;
  props: P & Pick<Frame, "returnFocusTo">;
  initial?: Module<P>;
  resolve: () => Promise<Module<P>>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [module, setModule] = useState(initial);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (module || failed) return;
    let active = true;
    resolve().then(
      (content) => {
        if (active) setModule(content);
      },
      (error) => {
        if (!active) return;
        setFailed(true);
        void reportRenderError(error);
      },
    );
    return () => {
      active = false;
    };
  }, [module, failed, resolve]);

  return (
    <DialogFrame
      {...frame}
      open
      className={module ? frame.className : undefined}
      returnFocusTo={props.returnFocusTo}
      showCloseButton={!busy && frame.showCloseButton !== false}
      onClose={busy ? undefined : props.close}
      focusFrame={!module}
    >
      <DialogBusyContext.Provider value={setBusy}>
        <PageLoader>
          {module ? (
            <module.default {...props} />
          ) : (
            <FormDialogContent
              title={t(typeof title === "function" ? title(props) : title)}
              cancelBtn={t("common.close")}
              onCancel={props.close}
              disableOk={!failed}
              okBtn={t("common.retry")}
              onOk={() => setFailed(false)}
            >
              {failed ? (
                <p role="alert">{t("ui.dialog.loadFailed")}</p>
              ) : (
                <LoadingSkeleton kind="form" className="grid gap-3">
                  <SkeletonBlock shape="rect" className="h-10 w-full rounded-xl" />
                  <SkeletonBlock shape="rect" className="h-10 w-2/3 rounded-xl" />
                </LoadingSkeleton>
              )}
            </FormDialogContent>
          )}
        </PageLoader>
      </DialogBusyContext.Provider>
    </DialogFrame>
  );
}
