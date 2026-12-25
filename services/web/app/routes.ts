import { index, route, type RouteConfig } from "@react-router/dev/routes";

import { sections } from "./journey";

export default [
  index("home.tsx"),
  route("account", "member.tsx"),
  ...["login", "register", ...Object.keys(sections)].map(section => route(":lang/" + section, "member.tsx", { id: "member-" + section })),
  route(":lang/products/:id", "details.tsx"),
  route(":lang/compare", "details.tsx", { id: "comparison" }),
  route(":lang/catalog", "browse.tsx"),
  route(":lang", "home.tsx", { id: "localized" })
] satisfies RouteConfig;
