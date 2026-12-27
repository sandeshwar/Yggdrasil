// Types for a small order service, used to explore the system map.
declare const app: {
  get(route: string, handler: (request: { params: { id: string } }) => Promise<unknown>): void;
};
declare const db: { query(text: string, args: unknown[]): Promise<unknown> };
declare const bus: { publish(topic: string, value: string): void };

app.get('/api/orders/:id', async (request) => {
  const order = await db.query('SELECT id, total FROM orders WHERE id = $1', [request.params.id]);
  bus.publish('order.viewed', request.params.id);
  return order;
});
