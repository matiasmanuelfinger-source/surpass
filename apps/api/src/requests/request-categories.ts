/** Los tipos de pedido y los estados. Aparte del controlador, así los usan los avisos sin ciclos. */
export const REQUEST_CATEGORIES = ['maintenance', 'security', 'administration', 'neighbors', 'other'] as const;
export const REQUEST_STATUSES = ['open', 'in_progress', 'resolved', 'rejected'] as const;
