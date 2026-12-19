'use client';

import { Bell } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/atoms/button';
import { Skeleton } from '@/components/atoms/skeleton';
import { EmptyState } from '@/components/molecules/empty-state';
import { ErrorState } from '@/components/molecules/error-state';
import { PageHeader } from '@/components/molecules/page-header';
import { PushToggle } from '@/components/molecules/push-toggle';
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
} from '@/hooks/use-notifications';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

export default function NotificationsPage() {
  const notifications = useNotifications();
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();
  const unread = notifications.data?.filter((item) => !item.readAt).length ?? 0;

  return (
    <div className="grid gap-8">
      <PageHeader
        title="Notifications"
        description="Updates about your loans and automatic collections."
        action={
          unread > 0 ? (
            <Button variant="outline" size="sm" onClick={() => markAll.mutate()} disabled={markAll.isPending}>
              Mark all read
            </Button>
          ) : undefined
        }
      />

      <PushToggle />

      <section className="rounded-2xl border">
        {notifications.isPending ? (
          <div className="space-y-3 p-6">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : notifications.isError ? (
          <ErrorState message="We could not load your notifications." onRetry={() => notifications.refetch()} />
        ) : notifications.data.length === 0 ? (
          <EmptyState icon={Bell} title="No notifications yet" description="We will let you know when something happens." />
        ) : (
          <ul className="divide-y">
            {notifications.data.map((item) => (
              <li key={item.id}>
                <Link
                  href={item.data?.url ?? '/notifications'}
                  onClick={() => {
                    if (!item.readAt) {
                      markRead.mutate(item.id);
                    }
                  }}
                  className="flex gap-3 px-6 py-4 transition-colors hover:bg-muted/40"
                >
                  <span
                    aria-hidden
                    className={cn(
                      'mt-1.5 size-2 shrink-0 rounded-full',
                      item.readAt ? 'bg-transparent' : 'bg-brand',
                    )}
                  />
                  <div className="min-w-0 space-y-0.5">
                    <p className={cn('text-sm', item.readAt ? 'font-medium' : 'font-semibold')}>{item.title}</p>
                    <p className="text-[13px] text-muted-foreground">{item.body}</p>
                    <p className="text-[11px] text-muted-foreground">{formatDateTime(item.createdAt)}</p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
