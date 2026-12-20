import { lazy, Suspense } from "react";
import { navigate, useRoute } from "../lib/router";
import { PageHeader, Skeleton } from "../ui/kit";
import { TabBar } from "../ui/tabs";

const Modules = lazy(() => import("./settings/Modules"));
const Facts = lazy(() => import("./settings/Facts"));
const Theme = lazy(() => import("./settings/Theme"));
const Users = lazy(() => import("./settings/Users"));
const TABS = [{ id: "modules", label: "Modules", view: Modules }, { id: "facts", label: "Facts", view: Facts }, { id: "theme", label: "Theme", view: Theme }, { id: "users", label: "Users", view: Users }] as const;

export default function Settings() {
  const { segments } = useRoute();
  const tab = TABS.find((item) => item.id === segments[1]) ?? TABS[0];
  const View = tab.view;
  return (
    <>
      <PageHeader title="Settings" />
      <TabBar label="Settings" tabs={TABS} value={tab.id} onChange={(id) => void navigate(`/admin/settings/${id}`)} />
      <div role="tabpanel" aria-labelledby={`tab-${tab.id}`}><Suspense fallback={<Skeleton className="h-96" />}><View /></Suspense></div>
    </>
  );
}
