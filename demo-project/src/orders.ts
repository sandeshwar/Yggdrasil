export async function getOrder(id: string) {
  const response = await fetch(`/api/orders/${id}`);
  if (!response.ok) throw new Error('Could not fetch the order');
  return response.json();
}
