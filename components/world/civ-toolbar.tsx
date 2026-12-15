"use client";
import { Checklist } from "@/components/onboarding/checklist";

import { useIsDesktop } from "@/components/mobile/viewport";
import { MobileTabBar } from "@/components/mobile/tab-bar";
import { AnimatePresence, motion } from "motion/react";
import { IntentLink as Link } from "@/components/navigation/intent-link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { LayersIcon, HistoryIcon, ArchiveIcon, InboxIcon, NotebookTextIcon, OrbitIcon, RepeatIcon, SettingsIcon, type LucideIcon } from "lucide-react";
import { SETTINGS_PATH, settingsPath } from "@/components/settings/sections";
import { useAgentStatus } from "@/components/onboarding/agent-status";
import type { SidebarProject } from "@/components/layout/app-sidebar";
import { useNotifications } from "@/lib/store/notifications-store";
import { useUi } from "@/lib/store/ui-store";
import { isProjectPath, PROJECTS_PATH } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { AGENT_PROVIDERS, PROVIDER_LABELS } from "@/lib/agent/types";
import { CivPanel } from "./civ-panel";
import { type PixelIconName } from "./pixel-icon";

/** The "t" from the Thunk wordmark, for the menu orb. */
function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 100" fill="currentColor" className={className} aria-hidden="true">
      {[18, 30, 42, 54, 66, 78].map((cy) => <circle key={cy} cx={18} cy={cy} r={5} />)}
      <circle cx={6} cy={42} r={5} />
      <circle cx={30} cy={42} r={5} />
      <circle cx={22} cy={90} r={5} />
      <circle cx={34} cy={90} r={5} />
    </svg>
  );
}

/** The menu's Settings row, with which agents can run sessions. Points at Agents when none can. Mounted only while the menu is open. */
function SettingsSlot({ render }: { render: (slot: { href: string; label: string; icon: PixelIconName; lucide: LucideIcon; detail: string }) => React.ReactNode }) {
  const agents = useAgentStatus();
  const ready = agents ? AGENT_PROVIDERS.filter((name) => agents[name].state === "ready") : [];
  const detail = !agents ? "" : ready.length > 1 ? "Agents ready" : ready.length === 1 ? `${PROVIDER_LABELS[ready[0]]} ready` : "Set up an agent";
  return render({ href: agents && !ready.length ? settingsPath("agents") : SETTINGS_PATH, label: "Settings", icon: "gear", lucide: SettingsIcon, detail });
}

/** Main menu, bottom-left: a round button that opens into Projects, Inbox, Notes, Routines and the Vault. */
export function CivToolbar({ projects, cityCount, noteCount, routineCount, vaultCount, notificationCount }: { projects: SidebarProject[]; cityCount: number; noteCount: number; routineCount: number; vaultCount: number; notificationCount: number }) {
  const desktop = useIsDesktop();
  const count = useNotifications((s) => s.loaded ? s.counts.action : notificationCount);
  const expanded = useUi((s) => s.hudExpanded);
  const setExpanded = useUi((s) => s.setHudExpanded);
  const pathname = usePathname();

  useEffect(() => {
    try { useUi.setState({ hudExpanded: localStorage.getItem("thunk.hud.expanded") === "on" }); } catch { /* Storage is optional. */ }
  }, []);

  useEffect(() => {
    if (pathname === "/notes" || pathname === "/vault" || pathname.startsWith("/inbox") || pathname.startsWith(SETTINGS_PATH)) setExpanded(false);
  }, [pathname, setExpanded]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, setExpanded]);

  type Slot = { href: string; label: string; icon: PixelIconName; lucide: LucideIcon; detail: string };
  const slots: Slot[] = [
    { href: PROJECTS_PATH, label: "Projects", icon: "castle", lucide: OrbitIcon, detail: `${cityCount} ${cityCount === 1 ? "project" : "projects"}` },
    { href: "/inbox/efforts", label: "Efforts", icon: "scroll", lucide: LayersIcon, detail: "Your work" },
    { href: "/inbox/relays", label: "Relay history", icon: "hourglass", lucide: HistoryIcon, detail: "All requests" },
    { href: "/inbox", label: "Inbox", icon: "bell", lucide: InboxIcon, detail: `${count} waiting` },
    { href: "/notes", label: "Notes", icon: "scroll", lucide: NotebookTextIcon, detail: `${noteCount} ${noteCount === 1 ? "note" : "notes"}` },
    { href: "/routines", label: "Routines", icon: "hourglass", lucide: RepeatIcon, detail: `${routineCount} active` },
    { href: "/vault", label: "Vault", icon: "chest", lucide: ArchiveIcon, detail: `${vaultCount} ${vaultCount === 1 ? "item" : "items"}` },
  ];

  const renderSlot = (slot: Slot) => {
                const active = slot.href === PROJECTS_PATH ? pathname === PROJECTS_PATH || isProjectPath(pathname) : slot.href === "/inbox" ? pathname === slot.href : slot.href.startsWith("/inbox/") ? pathname.startsWith(slot.href) : pathname.startsWith(slot.href.split("/").slice(0, 2).join("/"));
                return (
                  <Link
                    key={slot.href}
                    href={slot.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group focus-visible:ring-ring flex w-56 items-center gap-3 rounded-lg px-2 py-1.5 outline-none focus-visible:ring-2 world:rounded-none",
                      active ? "bg-muted world:bg-[color-mix(in_oklch,var(--w-bronze)_30%,transparent)] world:ring-1 world:ring-[var(--w-bronze)]" : "hover:bg-muted",
                    )}
                  >
                    <span className="text-muted-foreground group-hover:text-foreground flex size-8 shrink-0 items-center justify-center">
                      <slot.lucide className="size-4" />
                    </span>
                    <span className="pixel flex-1 text-sm world:text-base">{slot.label}</span>
                    <span className="pixel text-muted-foreground text-xs tabular-nums world:bg-foreground world:text-background world:px-1.5 world:text-[11px]">{slot.detail}</span>
                  </Link>
                );
              };

  if (!desktop) return <MobileTabBar count={count} />;

  return (
    // In dev, sit above the Next.js dev indicator that owns the bottom-left corner.
    <div className={cn("fixed left-4 z-30 flex flex-col items-start gap-2", process.env.NODE_ENV === "development" ? "bottom-18" : "bottom-4")}>
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.nav
            id="civ-toolbar-menu"
            aria-label="Main"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 2 }}
            transition={{ duration: 0.1, ease: "easeOut" }}
            style={{ transformOrigin: "bottom left" }}
          >
            <CivPanel bodyClassName="flex max-h-[70dvh] overflow-auto flex-col gap-1 p-1.5">
              {slots.map(renderSlot)}
              <Checklist projects={projects} />
              <SettingsSlot render={renderSlot} />
            </CivPanel>
          </motion.nav>
        )}
      </AnimatePresence>
      <motion.button
        type="button"
        aria-label={expanded ? "Close menu" : "Open menu"}
        aria-expanded={expanded}
        aria-controls="civ-toolbar-menu"
        onClick={() => setExpanded(!expanded)}
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.94 }}
        className={cn(
          "focus-visible:ring-ring relative flex items-center justify-center rounded-full outline-none focus-visible:ring-2",
          "bg-popover text-foreground size-12 border shadow-lg backdrop-blur",
        )}

      >
        <span className="flex size-9 items-center justify-center rounded-full">
          <motion.span animate={{ scale: expanded ? 0.85 : 1 }} transition={{ type: "spring", stiffness: 300, damping: 20 }}>
            <Mark className="h-6 w-auto" />
          </motion.span>
        </span>
      </motion.button>
    </div>
  );
}
