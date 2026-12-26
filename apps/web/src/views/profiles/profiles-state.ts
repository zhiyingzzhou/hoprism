import type { Models } from "../../lib/api";
import type { SequenceSection } from "../ProfileDialogSkeleton";

type ProfileInput = Models["ProfileInput"];
type Profile = Models["Profile"];

export type ImportDraft = { url: string; viaProxy: boolean };

export const newProfile = (): ProfileInput => ({
  name: "",
  url: "",
  desc: "",
  content: "",
  interval: 0,
  override: "",
  option: { allow_auto_update: true },
});

export type ProfileDialogAction =
  | "shareQr"
  | "editInfo"
  | "editFile"
  | "editRules"
  | "editProxies"
  | "editGroups"
  | "editOverride"
  | "editScript";

export const sequenceSections: Record<string, SequenceSection> = {
  editRules: "rules",
  editProxies: "proxies",
  editGroups: "proxy-groups",
};

export function toggleSelectedId(selected: string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
}

export function areAllSelected(docs: Pick<Profile, "id">[], selected: string[]): boolean {
  return docs.length > 0 && docs.every((item) => selected.includes(item.id));
}

export function currentProfileId(state?: Models["State"]): string | undefined {
  return state?.syncStatus === "in-sync" ? state.profile : undefined;
}
