"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Navbar } from "@/components/shared/navbar";
import { Footer } from "@/components/shared/footer";
import {
  formatPrice, formatPaise, formatDuration, getPropertyTypeLabel, getPropertyTypeIcon,
  zonedDateString, newIdempotencyKey,
} from "@/lib/utils";
import { propertyAPI, searchAPI, bookingAPI, reviewAPI, apiErrorMessage } from "@/lib/api";
import { socketClient } from "@/lib/socket";
import { useBookingStore } from "@/stores/booking-store";
import type { InventorySlot, Quote } from "@/types/booking";
import {
  Star, MapPin, Clock, Shield, Check, ChevronRight,
  Timer, Zap, Loader2, AlertCircle, Phone, Mail, Globe, RotateCcw,
  CalendarDays, CreditCard, Store, Users,
} from "lucide-react";

interface RoomData {
  id: string;
  name: string;
  type: string;
  basePrice: number;
  currency: string;
  capacity: { adults: number; children?: number };
  amenities: string[];
  images?: string[];
  size?: { value: number; unit: string };
}

interface PropertyData {
  id: string;
  name: string;
  slug: string;
  type: string;
  description: string;
  images: string[];
  location: { address?: string; city?: string };
  amenities: string[];
  policies: { cancellationPolicy?: string; minBookingHours?: number; maxBookingHours?: number };
  contact?: { phone?: string; email?: string; website?: string };
  rating: { average: number; count: number };
  priceRange: { min: number; max: number; currency: string };
  timezone?: string;
  payAtHotel?: boolean;
}

interface ReviewData {
  id: string;
  rating: number;
  title: string;
  comment: string;
  createdAt: string;
  userId?: { firstName?: string; lastName?: string };
  response?: { message: string };
}

const PACKAGE_HOURS = [1, 3, 6, 12, 24];

const POLICY_TEXT: Record<string, string> = {
  flexible: "Full refund until 1 hour before check-in",
  moderate: "Full refund until 6 hours before, 50% until 1 hour before",
  strict: "50% refund until 24 hours before check-in",
};

/** Back-to-back bookable slots from `startIndex` covering exactly `minutes`, or a reason why not. */
function selectRun(slots: InventorySlot[], startIndex: number, minutes: number): { ids: string[] } | { error: string } {
  const ids: string[] = [];
  let covered = 0;
  for (let i = startIndex; i < slots.length && covered < minutes; i++) {
    const slot = slots[i];
    if (i > startIndex && new Date(slot.startsAt).getTime() !== new Date(slots[i - 1].endsAt).getTime()) {
      return { error: "There's a gap in this room's schedule within that window." };
    }
    if (!slot.bookable) return { error: `${slot.startTime}–${slot.endTime} is not available.` };
    ids.push(slot.id);
    covered += slot.durationMinutes;
  }
  if (covered < minutes) return { error: "Not enough time left on this day for that duration." };
  if (covered > minutes) return { error: "That duration doesn't line up with this room's slots." };
  return { ids };
}

export default function PropertyDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const router = useRouter();
  const { setHoldData } = useBookingStore();

  const [loaded, setLoaded] = useState<{ slug: string; property: PropertyData | null; rooms: RoomData[] } | null>(null);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [bookingMode, setBookingMode] = useState<"hourly" | "overnight">("hourly");
  const [paymentMethod, setPaymentMethod] = useState<"online" | "pay_at_hotel">("online");
  const [guests, setGuests] = useState(2);
  const [reviews, setReviews] = useState<ReviewData[]>([]);
  const [imgError, setImgError] = useState(false);

  const property = loaded?.slug === slug ? loaded.property : null;
  useEffect(() => {
    if (property && !property.payAtHotel && paymentMethod === "pay_at_hotel") setPaymentMethod("online");
  }, [property?.id, property?.payAtHotel, paymentMethod]);
  const rooms = useMemo(() => (loaded?.slug === slug ? loaded.rooms : []), [loaded, slug]);
  const loading = loaded?.slug !== slug;
  const selectedRoom = rooms.find((r) => r.id === roomId) ?? rooms[0] ?? null;
  useEffect(() => {
    const capacity = selectedRoom?.capacity?.adults;
    if (capacity && guests > capacity) setGuests(capacity);
  }, [selectedRoom?.id, selectedRoom?.capacity?.adults, guests]);

  const timezone = property?.timezone || "Asia/Kolkata";
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => zonedDateString(timezone, i)), [timezone]);
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const date = pickedDate ?? days[0];

  const minHours = Math.max(1, property?.policies?.minBookingHours ?? 1);
  const maxHours = property?.policies?.maxBookingHours ?? 24;
  const packages = PACKAGE_HOURS.filter((h) => h >= minHours && h <= maxHours);
  const [pickedHours, setPickedHours] = useState<number | null>(null);
  const hours = pickedHours ?? packages[0] ?? minHours;
  const [startIndex, setStartIndex] = useState<number | null>(null);

  // Slots are stored with the (room, day) they belong to, so stale responses are ignored
  const slotsKey = property && selectedRoom ? `${selectedRoom.id}|${date}` : null;
  const [slotsState, setSlotsState] = useState<{ key: string; slots: InventorySlot[] } | null>(null);
  const slots = useMemo(
    () => (slotsState && slotsState.key === slotsKey ? slotsState.slots : []),
    [slotsState, slotsKey]
  );
  const slotsLoading = slotsKey !== null && slotsState?.key !== slotsKey;

  const [quoteState, setQuoteState] = useState<{ key: string; quote: Quote | null; error: string | null } | null>(null);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [bookingLoading, setBookingLoading] = useState(false);
  const holdKey = useRef<{ selection: string; key: string } | null>(null);

  // Property, rooms and reviews
  useEffect(() => {
    let active = true;
    propertyAPI.getBySlug(slug)
      .then(({ data }) => {
        if (!active) return;
        const prop: PropertyData = data.data.property;
        setLoaded({ slug, property: prop, rooms: data.data.rooms || [] });
        return reviewAPI.forProperty(prop.id, { limit: 5 }).then((res) => {
          if (active) setReviews(res.data.data.reviews || []);
        });
      })
      .catch(() => { if (active) setLoaded((prev) => prev?.slug === slug ? prev : { slug, property: null, rooms: [] }); });
    return () => { active = false; };
  }, [slug]);

  const fetchSlots = useCallback((): Promise<void> => {
    if (!property || !selectedRoom || !slotsKey) return Promise.resolve();
    const key = slotsKey;
    return searchAPI.searchSlots({ propertyId: property.id, roomId: selectedRoom.id, date })
      .then(({ data }) => setSlotsState({ key, slots: data.data.slots || [] }))
      .catch(() => setSlotsState({ key, slots: [] }));
  }, [property, selectedRoom, slotsKey, date]);

  // Slots for the chosen room and day
  useEffect(() => {
    fetchSlots();
  }, [fetchSlots]);

  // Live inventory: refresh when any slot at this property changes
  useEffect(() => {
    if (!property) return;
    socketClient.connect(localStorage.getItem("accessToken") || undefined);
    socketClient.subscribeToProperty(property.id);
    const socket = socketClient.getSocket();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onUpdate = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { fetchSlots(); }, 300);
    };
    socket?.on("slot:updated", onUpdate);
    return () => {
      clearTimeout(timer);
      socket?.off("slot:updated", onUpdate);
      socketClient.unsubscribeFromProperty(property.id);
    };
  }, [property, fetchSlots]);

  const selection = startIndex === null ? null : selectRun(slots, startIndex, hours * 60);
  const selectedIds = selection && "ids" in selection ? selection.ids : [];
  const selectionError = selection && "error" in selection ? selection.error : null;
  // The stay sent to the API: room type + [first slot start, last slot end)
  const stay = selectedIds.length > 0 && selectedRoom
    ? {
      roomId: selectedRoom.id,
      startsAt: slots.find((s) => s.id === selectedIds[0])!.startsAt,
      endsAt: slots.find((s) => s.id === selectedIds[selectedIds.length - 1])!.endsAt,
    }
    : null;
  const selectionKey = stay ? `${stay.roomId}|${stay.startsAt}|${stay.endsAt}` : "";

  // Server-side quote for the selection (plan §8.1: prices are always calculated on the server)
  useEffect(() => {
    if (!selectionKey) return;
    let active = true;
    const [roomId, startsAt, endsAt] = selectionKey.split("|");
    bookingAPI.quote({ roomId, startsAt, endsAt, guests: { adults: guests, children: 0 } })
      .then((res) => { if (active) setQuoteState({ key: selectionKey, quote: res.data.data, error: null }); })
      .catch((err) => {
        if (active) setQuoteState({ key: selectionKey, quote: null, error: apiErrorMessage(err, "Could not price this selection.") });
      });
    return () => { active = false; };
  }, [selectionKey, guests]);

  const currentQuote = quoteState && quoteState.key === selectionKey ? quoteState : null;
  const quote = selectionKey ? currentQuote?.quote ?? null : null;
  const quoteLoading = !!selectionKey && !currentQuote;
  const displayError = bookingError ?? currentQuote?.error ?? null;

  // Changing the room, day or duration starts a fresh selection
  const chooseRoom = (id: string) => {
    const room = rooms.find((item) => item.id === id);
    setRoomId(id);
    setStartIndex(null);
    setBookingError(null);
    if (room && guests > room.capacity.adults) setGuests(room.capacity.adults);
  };
  const chooseDate = (d: string) => { setPickedDate(d); setStartIndex(null); setBookingError(null); };
  const chooseHours = (h: number) => { setPickedHours(h); setStartIndex(null); setBookingError(null); };
  const hourlyPackages = packages.filter((h) => h < 24);
  const hasOvernight = packages.includes(24);
  useEffect(() => {
    if (property && !hourlyPackages.length && hasOvernight) {
      setBookingMode("overnight");
      setPickedHours(24);
    }
  }, [property, hourlyPackages.length, hasOvernight]);
  const chooseStart = (i: number) => { setStartIndex(i); setBookingError(null); };

  const handleReserve = async () => {
    if (!stay) return;
    if (!localStorage.getItem("accessToken")) {
      router.push("/login?redirect=" + encodeURIComponent(`/property/${slug}`));
      return;
    }

    // Same selection → same Idempotency-Key, so a double click or retry returns the same hold
    if (holdKey.current?.selection !== selectionKey) {
      holdKey.current = { selection: selectionKey, key: newIdempotencyKey() };
    }

    setBookingLoading(true);
    setBookingError(null);
    try {
      const { data } = await bookingAPI.createHold(
        { ...stay, guests: { adults: guests, children: 0 } },
        holdKey.current.key
      );
      if (paymentMethod === "pay_at_hotel") await bookingAPI.payAtHotel(data.data.booking.id);
      setHoldData({ booking: data.data.booking, holdExpiresAt: data.data.holdExpiresAt });
      router.push(`/booking/${data.data.booking.id}`);
    } catch (err) {
      setBookingError(apiErrorMessage(err, "Failed to reserve. Please try again."));
      holdKey.current = null;
      fetchSlots();
    } finally {
      setBookingLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[hsl(var(--background))]">
        <Navbar />
        <div className="pt-20 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
          <div className="animate-pulse space-y-6">
            <div className="h-72 rounded-2xl skeleton" />
            <div className="h-8 w-1/2 skeleton rounded" />
            <div className="h-4 w-3/4 skeleton rounded" />
          </div>
        </div>
      </div>
    );
  }

  if (!property) {
    return (
      <div className="min-h-screen bg-[hsl(var(--background))]">
        <Navbar />
        <div className="pt-20 flex items-center justify-center min-h-[60vh]">
          <div className="text-center">
            <AlertCircle className="mx-auto h-12 w-12 text-[hsl(var(--muted-foreground))] mb-4" />
            <h2 className="text-xl font-semibold mb-2">Property not found</h2>
            <p className="text-[hsl(var(--muted-foreground))] mb-4">The property you&apos;re looking for doesn&apos;t exist or has been removed.</p>
            <Link href="/search" className="px-6 py-2 rounded-xl bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] font-medium">
              Back to Search
            </Link>
          </div>
        </div>
        <Footer />
      </div>
    );
  }

  const locationAddress = typeof property.location?.address === "string" ? property.location.address : "";
  const locationCity = property.location?.city || "";
  const policy = property.policies?.cancellationPolicy || "moderate";
  const dayLabel = (d: string, i: number) =>
    i === 0 ? "Today" : i === 1 ? "Tomorrow"
      : new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));

  return (
    <div className="min-h-screen bg-[hsl(var(--background))]">
      <Navbar />

      <div className="pt-20 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))] mb-6">
          <Link href="/search" className="hover:text-[hsl(var(--foreground))]">Search</Link>
          <ChevronRight className="h-3 w-3" />
          <span className="text-[hsl(var(--foreground))]">{property.name}</span>
        </div>

        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-8">
            {/* Hero image */}
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="relative rounded-2xl overflow-hidden bg-gradient-to-br from-[hsl(var(--secondary))] to-[hsl(var(--muted))] h-72 sm:h-96">
              {property.images?.[0] && !imgError ? (
                <img src={property.images[0]} alt={property.name} className="absolute inset-0 w-full h-full object-cover" onError={() => setImgError(true)} />
              ) : (
                <div className="flex items-center justify-center h-full">
                  <span className="text-8xl opacity-20">{getPropertyTypeIcon(property.type)}</span>
                </div>
              )}
              <div className="absolute top-4 left-4 px-3 py-1.5 rounded-full bg-gradient-to-r from-[hsl(174,72%,46%)] to-[hsl(253,63%,58%)] text-white text-sm font-semibold">
                {getPropertyTypeLabel(property.type)}
              </div>
            </motion.div>

            {/* Property info */}
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
              <h1 className="text-2xl sm:text-3xl font-bold mb-2">{property.name}</h1>
              <div className="flex flex-wrap items-center gap-4 text-sm text-[hsl(var(--muted-foreground))] mb-4">
                <span className="flex items-center gap-1"><MapPin className="h-4 w-4" /> {locationAddress}{locationCity ? `, ${locationCity}` : ""}</span>
                <span className="flex items-center gap-1">
                  <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
                  {property.rating.count > 0 ? `${property.rating.average} (${property.rating.count} reviews)` : "No reviews yet"}
                </span>
              </div>
              <p className="text-[hsl(var(--muted-foreground))] leading-relaxed">{property.description}</p>

              {property.amenities?.length > 0 && (
                <div className="mt-6">
                  <h3 className="font-semibold mb-3">Amenities</h3>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {property.amenities.map((a) => (
                      <div key={a} className="flex items-center gap-2 p-2.5 rounded-xl bg-[hsl(var(--secondary))] text-sm">
                        <Check className="h-4 w-4 text-[hsl(var(--primary))]" />
                        <span className="capitalize">{a.replaceAll("_", " ")}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {property.contact && (
                <div className="mt-6">
                  <h3 className="font-semibold mb-3">Contact</h3>
                  <div className="flex flex-wrap gap-4 text-sm text-[hsl(var(--muted-foreground))]">
                    {property.contact.phone && <span className="flex items-center gap-1.5"><Phone className="h-4 w-4" /> {property.contact.phone}</span>}
                    {property.contact.email && <span className="flex items-center gap-1.5"><Mail className="h-4 w-4" /> {property.contact.email}</span>}
                    {property.contact.website && <span className="flex items-center gap-1.5"><Globe className="h-4 w-4" /> {property.contact.website}</span>}
                  </div>
                </div>
              )}
            </motion.div>

            {/* Room selection */}
            {rooms.length > 0 && (
              <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}>
                <h3 className="font-semibold text-lg mb-4">Choose a room</h3>
                <div className="space-y-3">
                  {rooms.map((room) => (
                    <button
                      key={room.id}
                      onClick={() => chooseRoom(room.id)}
                      className={`flex w-full items-center gap-4 rounded-xl border p-3 text-left transition-all ${
                        selectedRoom?.id === room.id
                          ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary)/0.05)] ring-2 ring-[hsl(var(--primary)/0.2)]"
                          : "border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.3)]"
                      }`}
                    >
                      <div className="h-24 w-32 shrink-0 overflow-hidden rounded-lg bg-[hsl(var(--secondary))] sm:h-28 sm:w-40">
                        {(room.images?.[0] || property.images?.[0]) && <img src={room.images?.[0] || property.images[0]} alt={room.name} className="h-full w-full object-cover" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h4 className="font-semibold">{room.name}</h4>
                        <p className="text-xs text-[hsl(var(--muted-foreground))] mt-1">
                          {room.size ? `${room.size.value} ${room.size.unit} · ` : ""}up to {room.capacity?.adults || 1} guests
                        </p>
                        {room.amenities?.length > 0 && <p className="mt-2 text-xs text-[hsl(var(--muted-foreground))]">{room.amenities.slice(0, 3).join(" · ")}</p>}
                        <p className="text-lg font-bold mt-2 gradient-text">
                          {formatPrice(room.basePrice)}<span className="text-xs text-[hsl(var(--muted-foreground))] font-normal">/hr</span>
                        </p>
                      </div>
                      {selectedRoom?.id === room.id && <span className="shrink-0 rounded-lg bg-[hsl(var(--primary))] px-3 py-2 text-sm font-semibold text-[hsl(var(--primary-foreground))]">Selected</span>}
                    </button>
                  ))}
                </div>
              </motion.div>
            )}

            {/* Stay and time selection */}
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }} className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 sm:p-6 space-y-5">
              <div>
                <h2 className="text-2xl font-bold">Select Your Stay &amp; Room</h2>
                <p className="text-sm text-[hsl(var(--muted-foreground))] mt-1">Choose a flexible hourly package or an overnight stay, then pick an available check-in time.</p>
              </div>
              <div className="inline-flex rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--secondary))] p-1">
                <button onClick={() => { setBookingMode("hourly"); if (hourlyPackages.length) chooseHours(hourlyPackages[0]); }} className={`rounded-lg px-4 py-2 text-sm font-semibold ${bookingMode === "hourly" ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]" : "text-[hsl(var(--muted-foreground))]"}`}><Clock className="mr-1.5 inline h-4 w-4" />Hourly Packages</button>
                <button disabled={!hasOvernight} onClick={() => { setBookingMode("overnight"); if (hasOvernight) chooseHours(24); }} className={`rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-40 ${bookingMode === "overnight" ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]" : "text-[hsl(var(--muted-foreground))]"}`}><Timer className="mr-1.5 inline h-4 w-4" />Overnight Stay</button>
              </div>
              <div>
                <h3 className="font-semibold text-lg mb-3"><CalendarDays className="mr-2 inline h-4 w-4 text-[hsl(var(--primary))]" />When</h3>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {days.map((d, i) => (
                    <button
                      key={d}
                      onClick={() => chooseDate(d)}
                      className={`px-4 py-2 rounded-xl border text-sm whitespace-nowrap transition-all ${
                        date === d ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary)/0.08)] font-semibold" : "border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.4)]"
                      }`}
                    >
                      {dayLabel(d, i)}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-[hsl(var(--muted-foreground))] mt-2">Times are local to the property ({timezone}).</p>
              </div>

              <div>
                <h3 className="font-semibold mb-3">{bookingMode === "overnight" ? "Overnight package" : "Choose a package"}</h3>
                <div className="flex flex-wrap gap-2">
                  {(bookingMode === "overnight" ? packages.filter((h) => h === 24) : hourlyPackages).map((h) => (
                    <button
                      key={h}
                      onClick={() => chooseHours(h)}
                      className={`px-4 py-2 rounded-xl border text-sm transition-all ${
                        hours === h ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary)/0.08)] font-semibold" : "border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.4)]"
                      }`}
                    >
                    {h === 24 ? "Overnight" : `${h} ${h === 1 ? "hour" : "hours"}`}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="font-semibold mb-3">Check-in time</h3>
                {slotsLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--primary))]" />
                    <span className="ml-2 text-sm text-[hsl(var(--muted-foreground))]">Loading availability…</span>
                  </div>
                ) : slots.length > 0 ? (
                  <>
                    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
                      {slots.map((slot, i) => {
                        const selected = selectedIds.includes(slot.id);
                        const isStart = startIndex === i;
                        return (
                          <button
                            key={slot.id}
                            onClick={() => slot.bookable && chooseStart(i)}
                            disabled={!slot.bookable}
                            className={`p-3 rounded-xl border text-center transition-all ${
                              selected
                                ? "bg-gradient-to-r from-[hsl(174,72%,46%)] to-[hsl(253,63%,58%)] text-white border-transparent shadow-lg"
                                : isStart
                                  ? "border-destructive/50 bg-destructive/5"
                                  : slot.bookable
                                    ? "border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.5)] cursor-pointer"
                                    : "border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.5)] cursor-not-allowed opacity-40"
                            }`}
                          >
                            <div className="text-xs font-semibold">{slot.startTime} – {slot.endTime}</div>
                            <div className={`text-xs mt-1 ${selected ? "text-white/80" : "text-[hsl(var(--muted-foreground))]"}`}>
                              {slot.bookable ? formatPrice(slot.basePrice) : slot.status === "booked" ? "Full" : "Past"}
                            </div>
                            {slot.bookable && slot.availableUnits <= 2 && (
                              <div className={`text-[10px] mt-0.5 ${selected ? "text-white/70" : "text-amber-600"}`}>{slot.availableUnits} left</div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap items-center gap-4 mt-3 text-xs text-[hsl(var(--muted-foreground))]">
                      <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-[hsl(var(--secondary))] border border-[hsl(var(--border))]" /> Available</span>
                      <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-[hsl(var(--muted)/0.5)]" /> Full / past</span>
                      <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-gradient-to-r from-[hsl(174,72%,46%)] to-[hsl(253,63%,58%)]" /> Your stay</span>
                    </div>
                    {selectionError && (
                      <p className="mt-3 text-sm text-destructive flex items-center gap-1.5"><AlertCircle className="h-4 w-4" /> {selectionError}</p>
                    )}
                  </>
                ) : (
                  <div className="py-12 text-center rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                    <Clock className="mx-auto h-8 w-8 text-[hsl(var(--muted-foreground))] mb-3" />
                    <p className="text-sm text-[hsl(var(--muted-foreground))]">
                      {rooms.length === 0 ? "No rooms are listed for this property yet." : "No availability on this day. Try another date."}
                    </p>
                  </div>
                )}
              </div>
            </motion.div>

            {/* Reviews (real, from completed stays) */}
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.4 }}>
              <h3 className="font-semibold text-lg mb-4">Reviews</h3>
              {reviews.length === 0 ? (
                <p className="text-sm text-[hsl(var(--muted-foreground))]">No reviews yet. Reviews come from guests who completed a stay.</p>
              ) : (
                <div className="space-y-4">
                  {reviews.map((review) => {
                    const name = [review.userId?.firstName, review.userId?.lastName?.[0]].filter(Boolean).join(" ") || "Guest";
                    return (
                      <div key={review.id} className="p-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[hsl(174,72%,46%)] to-[hsl(253,63%,58%)] flex items-center justify-center text-white text-sm font-bold">{name[0]}</div>
                            <span className="font-medium text-sm">{name}</span>
                          </div>
                          <div className="flex items-center gap-1">
                            {Array.from({ length: review.rating }, (_, j) => <Star key={j} className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />)}
                          </div>
                        </div>
                        <p className="text-sm font-medium">{review.title}</p>
                        <p className="text-sm text-[hsl(var(--muted-foreground))] mt-1">{review.comment}</p>
                        {review.response?.message && (
                          <p className="text-xs mt-2 pl-3 border-l-2 border-[hsl(var(--primary)/0.4)] text-[hsl(var(--muted-foreground))]">Host: {review.response.message}</p>
                        )}
                        <p className="text-xs text-[hsl(var(--muted-foreground))] mt-2">{new Date(review.createdAt).toLocaleDateString("en-IN")}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </motion.div>
          </div>

          {/* Booking summary and payment */}
          <div className="lg:col-span-1">
            <div className="sticky top-24">
              <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <span className="text-xs font-semibold uppercase tracking-wide text-[hsl(var(--primary))]">Your Selection</span>
                    <div className="text-xl font-bold">{selectedRoom?.name || "Select a room"}</div>
                  </div>
                  <span className="rounded-full bg-[hsl(var(--secondary))] px-3 py-1 text-xs font-semibold">{hours === 24 ? "Overnight" : `${hours} Hours`}</span>
                </div>

                <div className="space-y-3 mb-6">
                  <div className="p-3 rounded-xl bg-[hsl(var(--secondary))]">
                    <div className="text-xs text-[hsl(var(--muted-foreground))] mb-1">Room</div>
                    <div className="font-medium text-sm">{selectedRoom?.name || "Select a room"}</div>
                  </div>
                  <div className="p-3 rounded-xl bg-[hsl(var(--secondary))]">
                    <div className="text-xs text-[hsl(var(--muted-foreground))] mb-1">Your stay</div>
                    <div className="font-medium text-sm">
                      {quote
                        ? `${quote.checkIn.time} → ${quote.checkOut.time}${quote.checkOut.date !== quote.checkIn.date ? " (next day)" : ""} · ${formatDuration(quote.totalDurationMinutes)}`
                        : "Pick a check-in time"}
                    </div>
                  </div>
                  <div className="flex items-center justify-between rounded-xl border border-[hsl(var(--border))] p-3">
                    <span className="flex items-center gap-2 text-sm font-medium"><Users className="h-4 w-4 text-[hsl(var(--primary))]" />Guests</span>
                    <select aria-label="Number of adults" value={guests} onChange={(event) => setGuests(Number(event.target.value))} className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm">
                      {[1, 2, 3, 4, 5, 6].filter((count) => count <= (selectedRoom?.capacity?.adults || 2)).map((count) => <option key={count} value={count}>{count} {count === 1 ? "Adult" : "Adults"}</option>)}
                    </select>
                  </div>
                </div>

                <fieldset className="mb-5 space-y-2">
                  <legend className="mb-2 text-sm font-semibold">Payment Option</legend>
                  <label className={`flex cursor-pointer items-center justify-between rounded-xl border p-3 text-sm transition-colors ${paymentMethod === "online" ? "border-[hsl(var(--primary))] bg-[hsl(var(--secondary))]" : "border-[hsl(var(--border))]"}`}>
                    <span className="flex items-center gap-2"><input type="radio" name="payment" value="online" checked={paymentMethod === "online"} onChange={() => setPaymentMethod("online")} className="accent-[hsl(var(--primary))]" /><CreditCard className="h-4 w-4 text-[hsl(var(--primary))]" />Pay Online (Instant)</span>
                    <CreditCard className="h-4 w-4 text-[hsl(var(--primary))]" />
                  </label>
                  <label className={`flex items-center justify-between rounded-xl border p-3 text-sm transition-colors ${property.payAtHotel ? "cursor-pointer" : "cursor-not-allowed opacity-60"} ${paymentMethod === "pay_at_hotel" ? "border-[hsl(var(--primary))] bg-[hsl(var(--secondary))]" : "border-[hsl(var(--border))]"}`}>
                    <span className="flex items-center gap-2"><input type="radio" name="payment" value="pay_at_hotel" checked={paymentMethod === "pay_at_hotel"} disabled={!property.payAtHotel} onChange={() => setPaymentMethod("pay_at_hotel")} className="accent-[hsl(var(--primary))]" /><Store className="h-4 w-4 text-[hsl(var(--primary))]" />Pay at Hotel</span>
                    {!property.payAtHotel && <span className="text-xs">Unavailable</span>}
                  </label>
                  {property.payAtHotel && <p className="text-xs text-[hsl(var(--muted-foreground))]">Reserve now and settle your bill at the hotel.</p>}
                </fieldset>

                {quoteLoading && (
                  <div className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))] mb-6"><Loader2 className="h-4 w-4 animate-spin" /> Calculating price…</div>
                )}
                {quote && !quoteLoading && (
                  <div className="space-y-2 mb-6 text-sm">
                    {quote.pricing.items.map((item, i) => (
                      <div key={i} className="flex justify-between gap-3">
                        <span className="text-[hsl(var(--muted-foreground))]">{item.description}</span>
                        <span className="whitespace-nowrap">{formatPaise(item.amountPaise)}</span>
                      </div>
                    ))}
                    <div className="border-t border-[hsl(var(--border))] pt-2 flex justify-between font-bold">
                      <span>Total</span>
                      <span className="gradient-text">{formatPaise(quote.pricing.totalPaise)}</span>
                    </div>
                  </div>
                )}

                {displayError && (
                  <div className="mb-4 p-3 rounded-lg bg-destructive/10 text-destructive text-sm border border-destructive/20 flex items-start gap-2">
                    <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                    <span>{displayError}</span>
                  </div>
                )}

                <button
                  onClick={handleReserve}
                  disabled={!quote || quoteLoading || bookingLoading}
                  className="w-full py-3 rounded-xl bg-gradient-to-r from-[hsl(174,72%,46%)] to-[hsl(253,63%,58%)] text-white font-semibold shadow-lg hover:shadow-xl transition-all hover:scale-[1.02] disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100 flex items-center justify-center gap-2"
                >
                  {bookingLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <><Zap className="h-4 w-4" /> {paymentMethod === "pay_at_hotel" ? "Reserve Now" : "Continue to Payment"}</>}
                </button>

                <p className="text-xs text-center text-[hsl(var(--muted-foreground))] mt-3 flex items-center justify-center gap-1">
                  <Timer className="h-3 w-3" /> {paymentMethod === "pay_at_hotel" ? "Your reservation is confirmed; pay when you arrive." : "We hold your slot for 10 minutes while you pay."}
                </p>

                <div className="mt-6 pt-4 border-t border-[hsl(var(--border))] space-y-2">
                  <div className="flex items-start gap-2 text-xs text-[hsl(var(--muted-foreground))]"><RotateCcw className="h-3.5 w-3.5 mt-0.5 text-[hsl(var(--primary))]" /> <span><span className="capitalize">{policy}</span> cancellation: {POLICY_TEXT[policy] ?? "see property policy"}</span></div>
                  <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]"><Shield className="h-3.5 w-3.5 text-[hsl(var(--primary))]" /> {paymentMethod === "pay_at_hotel" ? "No online payment required" : "Secure payment via Razorpay"}</div>
                  <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]"><Check className="h-3.5 w-3.5 text-[hsl(var(--primary))]" /> Price calculated and locked by the server</div>
                </div>
              </motion.div>
            </div>
          </div>
        </div>
      </div>

      <Footer />
    </div>
  );
}
