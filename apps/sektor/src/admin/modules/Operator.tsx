import { useEffect } from "react";
import { useAdmin } from "../lib/context";
import { OperatorWorkspace } from "../operator/OperatorWorkspace";

/** /admin/operator: the Operator as a full screen. */
export default function Operator() {
  const { setFocusMode } = useAdmin();
  useEffect(() => { setFocusMode(true); return () => setFocusMode(false); }, [setFocusMode]);
  return <div className="h-[calc(100dvh-3.5rem)]"><OperatorWorkspace /></div>;
}
