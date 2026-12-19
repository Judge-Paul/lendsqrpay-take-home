'use client';

import { Button } from '@/components/atoms/button';
import { Spinner } from '@/components/atoms/spinner';
import { usePushNotifications } from '@/hooks/use-push';

export function PushToggle() {
  const push = usePushNotifications();

  if (!push.supported) {
    return null;
  }

  return (
    <div className="flex items-center justify-between gap-4 rounded-2xl border p-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">Browser notifications</p>
        <p className="text-[13px] text-muted-foreground">
          Get an alert on this device when an Auto-repay attempt finishes.
        </p>
        {push.error ? (
          <p role="alert" className="mt-1 text-[13px] text-destructive">
            {push.error}
          </p>
        ) : null}
      </div>
      <Button
        variant={push.subscribed ? 'outline' : 'brand'}
        size="sm"
        onClick={() => (push.subscribed ? push.disable() : push.enable())}
        disabled={push.pending}
      >
        {push.pending ? <Spinner /> : null}
        {push.subscribed ? 'Turn off' : 'Enable'}
      </Button>
    </div>
  );
}
