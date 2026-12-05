import { SUPPORT_URL } from "@pandian/client";
import { useEffect } from "react";
import { PillButtonUI } from "../src/PillButtonUI";
import { clearToasts, showToast, ToastViewportUI } from "../src/ToastUI";

const meta = { title: "Shared UI / Toast" };
export default meta;

export const Notifications = () => {
    useEffect(() => () => clearToasts(), []);
    return (
        <div className="flex flex-wrap gap-2">
            <PillButtonUI tone="black" onClick={() => showToast({
                tone: "error",
                title: "Couldn't save your changes",
                message: "Pandian couldn't reach the server. Check your connection and try again.",
                actions: [{ label: "Retry", onClick: () => { showToast({ tone: "success", title: "Changes saved" }); } }],
                supportHref: `${SUPPORT_URL}/new`,
            })}>Show error</PillButtonUI>
            <PillButtonUI tone="white" onClick={() => showToast({ tone: "success", title: "Changes saved" })}>Show success</PillButtonUI>
            <PillButtonUI tone="white" onClick={() => showToast({ tone: "info", title: "Your export is ready" })}>Show information</PillButtonUI>
            <ToastViewportUI />
        </div>
    );
};
