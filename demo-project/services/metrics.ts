declare const bus: { subscribe(topic: string, callback: (id: string) => void): void };

const visits = new Map<string, number>();
bus.subscribe('order.viewed', (id) => {
  visits.set(id, (visits.get(id) ?? 0) + 1);
});
