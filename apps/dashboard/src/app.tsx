import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider, ProtectedRoute } from './auth';
import { AppShell } from './components/layout';
import { ApiKeysPage, DeliveriesPage, DeliveryDetailPage, EndpointsPage, EventDetailPage, EventsPage, LoginPage, OverviewPage } from './pages';

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });

export function App() {
  return <QueryClientProvider client={queryClient}><BrowserRouter><AuthProvider><Routes><Route path="/login" element={<LoginPage />} /><Route path="/register" element={<LoginPage register />} /><Route element={<ProtectedRoute><AppShell /></ProtectedRoute>}><Route index element={<OverviewPage />} /><Route path="endpoints" element={<EndpointsPage />} /><Route path="events" element={<EventsPage />} /><Route path="events/:eventId" element={<EventDetailPage />} /><Route path="deliveries" element={<DeliveriesPage />} /><Route path="deliveries/:deliveryId" element={<DeliveryDetailPage />} /><Route path="api-keys" element={<ApiKeysPage />} /></Route></Routes></AuthProvider></BrowserRouter></QueryClientProvider>;
}
