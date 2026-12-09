import { eventsKey } from '../../data/sources';
import { useResource } from '../../data/store';
import type { OpsEventsResponse } from '../../types';
import { EventList } from '../events/EventList';

export function ServiceEventsTab({ name }: { name: string }) {
  const ev = useResource<OpsEventsResponse>(eventsKey({ limit: 200, service: name }), 5000);
  return <EventList events={ev.data?.events ?? []} loading={ev.loading} error={ev.error} empty={`${name} 还没有编排事件`} />;
}
