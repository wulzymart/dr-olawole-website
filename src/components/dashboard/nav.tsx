"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bot,
  CalendarDays,
  CalendarRange,
  ChartColumn,
  Code,
  FileText,
  Globe,
  Images,
  Inbox,
  LayoutDashboard,
  Lightbulb,
  Settings,
  SquarePen,
  Stethoscope,
  Tag,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

type NavItem = { href: string; label: string; icon: LucideIcon; exact?: boolean };
type NavGroup = { label: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Practice",
    items: [
      { href: "/dashboard", label: "Overview", icon: LayoutDashboard, exact: true },
      { href: "/dashboard/bookings", label: "Consultations", icon: Stethoscope },
      { href: "/dashboard/schedule", label: "Schedule", icon: CalendarDays },
      { href: "/dashboard/services", label: "Prices and durations", icon: Tag },
    ],
  },
  {
    label: "Studio",
    items: [
      { href: "/dashboard/social", label: "Calendar", icon: CalendarRange, exact: true },
      { href: "/dashboard/social/new", label: "New post", icon: SquarePen },
      { href: "/dashboard/social/bulk", label: "Bulk schedule", icon: Upload },
      { href: "/dashboard/social/ideas", label: "Ideas", icon: Lightbulb },
      { href: "/dashboard/social/inbox", label: "Inbox", icon: Inbox },
      { href: "/dashboard/social/analytics", label: "Analytics", icon: ChartColumn },
      { href: "/dashboard/articles", label: "Articles", icon: FileText },
      { href: "/dashboard/content", label: "Website content", icon: Globe },
      { href: "/dashboard/media", label: "Media", icon: Images },
    ],
  },
  {
    label: "Tools",
    items: [
      { href: "/dashboard/assistant", label: "Assistant", icon: Bot },
      { href: "/dashboard/social/accounts", label: "Accounts", icon: Users },
      { href: "/dashboard/social/developer", label: "Developer", icon: Code },
    ],
  },
  {
    label: "",
    items: [{ href: "/dashboard/settings", label: "Settings", icon: Settings }],
  },
];

export function DashboardNav({ badge }: { badge?: number }) {
  const path = usePathname();
  return (
    <nav aria-label="Dashboard" className="flex gap-1 overflow-x-auto max-lg:scrollbar-hide lg:scrollbar-theme lg:h-full lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto lg:pr-2">
      {NAV_GROUPS.map((group) => (
        <div key={group.label || group.items[0].href} className="contents lg:block lg:space-y-0.5">
          {group.label ? (
            <p className="hidden px-3.5 pb-1 pt-4 text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-mint-200/70 lg:block">
              {group.label}
            </p>
          ) : null}
          {group.items.map(({ href, label, icon: Icon, exact }) => {
            const active = exact ? path === href : path.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex shrink-0 items-center gap-3 rounded-xl px-3.5 py-2.5 text-[0.95rem] font-semibold transition-colors",
                  active ? "bg-cream text-pine-900" : "text-mint-200/85 hover:bg-white/10 hover:text-cream",
                )}
              >
                <Icon className="size-[1.15rem]" aria-hidden />
                <span className="whitespace-nowrap">{label}</span>
                {href === "/dashboard/bookings" && badge ? (
                  <span className="ml-auto rounded-full bg-coral-400 px-2 py-0.5 text-xs font-bold text-pine-950">{badge}</span>
                ) : null}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
