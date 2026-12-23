import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import "dayjs/locale/zh-cn";
import "dayjs/locale/en";
import { memo } from "react";
import { useI18n } from "@/i18n";
import { useDisplayClock } from "@/lib/useDisplayClock";

dayjs.extend(relativeTime);

export const RelativeTime = memo(function RelativeTime({ start }: { start: string | number }) {
  const now = useDisplayClock();
  const { language } = useI18n();
  return (
    <>
      {dayjs(start)
        .locale(language === "en-US" ? "en" : "zh-cn")
        .from(now)}
    </>
  );
});
