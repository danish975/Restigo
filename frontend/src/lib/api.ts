import axios from 'axios';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api/v1';

const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
  timeout: 15000,
});

// Request interceptor: attach access token
api.interceptors.request.use((config) => {
  if (typeof window !== 'undefined') {
    const token = localStorage.getItem('accessToken');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
  }
  return config;
});

// Response interceptor: handle token refresh
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;
      try {
        const { data } = await axios.post(`${API_BASE_URL}/auth/refresh`, {}, { withCredentials: true });
        const newToken = data.data.accessToken;
        localStorage.setItem('accessToken', newToken);
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return api(originalRequest);
      } catch {
        localStorage.removeItem('accessToken');
        if (typeof window !== 'undefined') {
          window.location.href = '/login';
        }
        return Promise.reject(error);
      }
    }
    return Promise.reject(error);
  }
);

export default api;

// ─── API Functions ───

/** Request body or query parameters. */
type Payload = Record<string, unknown>;

export const authAPI = {
  register: (data: Payload) => api.post('/auth/register', data),
  login: (data: Payload) => api.post('/auth/login', data),
  logout: () => api.post('/auth/logout'),
  me: () => api.get('/auth/me'),
  refreshToken: () => api.post('/auth/refresh'),
  requestOtp: (data: Payload) => api.post('/auth/otp/request', data),
  verifyOtp: (data: Payload) => api.post('/auth/otp/verify', data),
};

export const propertyAPI = {
  list: (params?: Payload) => api.get('/properties', { params }),
  getBySlug: (slug: string) => api.get(`/properties/${slug}`),
  create: (data: Payload) => api.post('/properties', data),
  update: (id: string, data: Payload) => api.put(`/properties/${id}`, data),
  mine: () => api.get('/properties/provider/mine'),
};

export const searchAPI = {
  search: (params: Payload) => api.get('/search', { params }),
  searchSlots: (params: Payload) => api.get('/search/slots', { params }),
};

/** The API's error message for a failed request, or `fallback`. */
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const body = err.response?.data as { error?: { message?: string } } | undefined;
    return body?.error?.message ?? fallback;
  }
  return fallback;
}

export const apiStatus = (err: unknown): number | undefined =>
  axios.isAxiosError(err) ? err.response?.status : undefined;

const idem = (key: string) => ({ headers: { 'Idempotency-Key': key } });

/** A stay: one room type and a [startsAt, endsAt) interval in whole hours (ISO instants). */
type Selection = { roomId: string; startsAt: string; endsAt: string; guests?: { adults: number; children: number } };

export const bookingAPI = {
  quote: (data: Selection) => api.post('/bookings/quote', data),
  /** `key` identifies one reservation attempt; reuse it when retrying the same request. */
  createHold: (data: Selection, key: string) => api.post('/bookings/hold', data, idem(key)),
  payAtHotel: (id: string) => api.post(`/bookings/${id}/pay-at-hotel`),
  // No confirm call: bookings are confirmed server-side from verified payment evidence.
  cancel: (id: string, reason: string) => api.post(`/bookings/${id}/cancel`, { reason }),
  list: (params?: { page?: number; limit?: number; status?: string }) => api.get('/bookings', { params }),
  getById: (id: string) => api.get(`/bookings/${id}`),
};

export const paymentAPI = {
  createOrder: (bookingId: string, key: string) => api.post('/payments/order', { bookingId }, idem(key)),
  verify: (data: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) =>
    api.post('/payments/verify', data),
  /** Dev/demo only: available when the API runs without Razorpay keys. */
  simulateSuccess: (bookingId: string) => api.post('/payments/simulate-success', { bookingId }),
};

export const reviewAPI = {
  forProperty: (propertyId: string, params?: { page?: number; limit?: number }) =>
    api.get(`/reviews/property/${propertyId}`, { params }),
};

export const hostAPI = {
  overview: () => api.get('/host/overview'),
  bookings: (params?: { page?: number; limit?: number; status?: string }) => api.get('/host/bookings', { params }),
  checkIn: (id: string) => api.post(`/bookings/${id}/check-in`),
  checkOut: (id: string) => api.post(`/bookings/${id}/check-out`),
  noShow: (id: string) => api.post(`/bookings/${id}/no-show`),
};

export const adminAPI = {
  overview: () => api.get('/admin/overview'),
  pendingProperties: () => api.get('/admin/properties/pending'),
  approveProperty: (id: string) => api.patch(`/admin/properties/${id}/approve`),
  rejectProperty: (id: string, reason: string) => api.patch(`/admin/properties/${id}/reject`, { reason }),
  refunds: (params?: { status?: string }) => api.get('/admin/refunds', { params }),
};

export const roomAPI = {
  getByProperty: (propertyId: string) => api.get(`/rooms/${propertyId}`),
  create: (data: Payload) => api.post('/rooms', data),
};
