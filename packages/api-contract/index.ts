import createClient from "openapi-fetch";
import type { paths } from "./schema";

export type { components, paths } from "./schema";
export const api = createClient<paths>({ baseUrl: "/api", credentials: "same-origin" });
