import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { focusSetting } from "./catalog";

export function useSettingFocus(ready = true) {
  const [params] = useSearchParams(),
    section = params.get("section");
  useEffect(() => {
    if (ready) focusSetting(section);
  }, [section, ready]);
  return section;
}
