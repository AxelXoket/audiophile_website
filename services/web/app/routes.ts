import { index, route, type RouteConfig } from "@react-router/dev/routes";

export default [
  index("home.tsx"),
  route("account", "member.tsx"),
  route(":lang/products/:id", "details.tsx"),
  route(":lang/compare", "details.tsx", { id: "comparison" }),
  route(":lang/catalog", "browse.tsx"),
  route(":lang", "home.tsx", { id: "localized" })
] satisfies RouteConfig;
