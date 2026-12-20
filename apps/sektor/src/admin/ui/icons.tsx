import {
  Activity, Bell, BookOpenText, Bookmark, Bot, Box, Boxes, Briefcase, Building2, Calendar, Camera, CircleHelp, ClipboardList, Coffee, CreditCard, Database,
  FileText, Flag, Folder, Gauge, Gift, GitBranch, Globe, GraduationCap, Heart, House, Image, Images, Inbox, Layers, LayoutDashboard, LayoutGrid, Link2,
  List, Mail, MapPin, Megaphone, MessageSquare, Music, Newspaper, Package, Palette, PanelTop, PanelsTopLeft, PenLine, Phone, Plug, Quote, Rocket, Settings, ShieldCheck,
  ShoppingBag, SlidersHorizontal, Star, Store, Tag, Terminal, Ticket, Trophy, Truck, Users, Utensils, Video, Wrench, type LucideIcon, type LucideProps,
} from "lucide-react";

/** Icon names a module or section may use. Anything else falls back to Box. */
export const ICON_MAP: Readonly<Record<string, LucideIcon>> = {
  Box, Boxes, Package, ShoppingBag, Store, Tag, Ticket, CreditCard, Users, Briefcase, Building2, GraduationCap, Trophy, Star, Heart, Calendar, MapPin,
  Utensils, Coffee, Music, Video, Camera, Image, Images, Newspaper, FileText, BookOpenText, Bookmark, PenLine, Quote, MessageSquare, Mail, Phone, Megaphone, Bell, Inbox,
  ClipboardList, List, Folder, Database, Layers, LayoutGrid, LayoutDashboard, PanelTop, PanelsTopLeft, Gauge, Activity, Globe, Link2, Flag, Gift, Truck, Wrench, Plug, Palette,
  Rocket, ShieldCheck, GitBranch, Terminal, Bot, Settings, SlidersHorizontal, CircleHelp, House,
};
export const PICKABLE_ICONS = Object.keys(ICON_MAP).filter((name) => !["LayoutDashboard", "Settings", "SlidersHorizontal", "PanelTop", "PanelsTopLeft"].includes(name));

export function NamedIcon({ name, ...props }: { name: string } & LucideProps) {
  const Icon = (Object.hasOwn(ICON_MAP, name) ? ICON_MAP[name] : undefined) ?? Box;
  return <Icon size={18} strokeWidth={1.75} aria-hidden {...props} />;
}
