import { create } from 'zustand';
import { Booking } from '@/types/booking';

/**
 * Hands the just-created hold from the property page to the checkout page.
 * The checkout page always re-reads the booking from the API, which is authoritative.
 */
interface BookingState {
  holdData: { booking: Booking; holdExpiresAt: string } | null;
  setHoldData: (data: { booking: Booking; holdExpiresAt: string } | null) => void;
  reset: () => void;
}

export const useBookingStore = create<BookingState>((set) => ({
  holdData: null,
  setHoldData: (data) => set({ holdData: data }),
  reset: () => set({ holdData: null }),
}));
