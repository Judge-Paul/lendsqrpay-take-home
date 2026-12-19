'use client';

import { ArrowLeftRight, Bell, HandCoins, Home, LogOut } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/atoms/avatar';
import { Logo } from '@/components/atoms/logo';
import { NavLink } from '@/components/molecules/nav-link';
import { useUnreadCount } from '@/hooks/use-notifications';
import { useSession, useSignOut } from '@/hooks/use-session';
import { initials } from '@/lib/format';

const NAV_ITEMS = [
  { href: '/', label: 'Home', icon: Home },
  { href: '/transfers', label: 'Send money', icon: ArrowLeftRight },
  { href: '/loans', label: 'Loans', icon: HandCoins },
  { href: '/notifications', label: 'Notifications', icon: Bell },
];

export function Sidebar() {
  const { data: user } = useSession();
  const { data: unread } = useUnreadCount();
  const signOut = useSignOut();
  const name = user ? `${user.firstName} ${user.lastName}` : '';

  return (
    <aside className="flex h-full flex-col gap-8 bg-sidebar px-4 py-6">
      <div className="px-3">
        <Logo />
      </div>
      <nav aria-label="Main" className="flex flex-col gap-1">
        {NAV_ITEMS.map((item) => (
          <NavLink key={item.href} {...item} badge={item.href === '/notifications' ? unread : undefined} />
        ))}
      </nav>
      <div className="mt-auto flex items-center gap-3 rounded-xl px-3 py-2">
        <Avatar>
          <AvatarFallback>{initials(name || 'L P')}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{name}</p>
          <p className="truncate text-xs text-muted-foreground">{user?.email}</p>
        </div>
        <button
          type="button"
          onClick={() => signOut.mutate()}
          className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label="Sign out"
        >
          <LogOut className="size-4" />
        </button>
      </div>
    </aside>
  );
}
