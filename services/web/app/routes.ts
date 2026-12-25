import { index, layout, route, type RouteConfig } from "@react-router/dev/routes";

import { sections } from "./journey";

export default [
  index("home.tsx"),
  route("account", "member.tsx"),
  // Every address under a language first passes the check for a known one.
  layout("lost.tsx", { id: "languages" }, [
    ...["login", "register", ...Object.keys(sections)].map(section => route(":lang/" + section, "member.tsx", { id: "member-" + section })),
    route(":lang/products/:id", "details.tsx"),
    route(":lang/compare", "details.tsx", { id: "comparison" }),
    route(":lang/catalog", "browse.tsx"),
    route(":lang", "home.tsx", { id: "localized" })
  ]),
  route("*", "lost.tsx")
] satisfies RouteConfig;
