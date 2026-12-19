/**
 * Editable content for the marketing homepage.
 *
 * Everything shown on the landing page (sample properties, packages, prices,
 * testimonials) lives here so copy and pricing can be changed without touching
 * layout code. Prices are integer paise, matching the rest of the app
 * (₹999 → 99900) and are formatted with `formatPaise` from `@/lib/utils`.
 *
 * NOTE: these are sample listings for the landing page, not live inventory.
 * Swap them for API data (e.g. featured properties) when that endpoint exists.
 */

export type StayFilter = "all" | "hourly" | "half-day" | "full-day" | "luxury" | "budget";

export type Amenity = "wifi" | "ac" | "parking" | "breakfast" | "tv" | "shower";

export interface StayPackage {
  label: string;      // "3 Hours", "6 Hours", "Full Day"
  hours: number;      // used for the search query string
  pricePaise: number;
}

export interface SampleStay {
  id: string;
  name: string;
  area: string;
  city: string;
  image: string;
  imageAlt: string;
  rating: number;
  reviews: number;
  packages: StayPackage[];
  amenities: Amenity[];
  availability: { label: string; tone: "available" | "limited" };
  tags: Exclude<StayFilter, "all">[];
}

export const STAY_FILTERS: { id: StayFilter; label: string }[] = [
  { id: "all", label: "All Stays" },
  { id: "hourly", label: "Hourly Stays" },
  { id: "half-day", label: "Half Day" },
  { id: "full-day", label: "Full Day" },
  { id: "luxury", label: "Luxury Hotels" },
  { id: "budget", label: "Budget Friendly" },
];

export const DURATIONS = [
  { hours: 3, label: "3 Hours" },
  { hours: 6, label: "6 Hours" },
  { hours: 12, label: "12 Hours" },
  { hours: 24, label: "Full Day" },
] as const;

export const SAMPLE_STAYS: SampleStay[] = [
  {
    id: "marigold-suites",
    name: "The Marigold Suites",
    area: "Bandra West",
    city: "Mumbai",
    image: "/landing/city-room.webp",
    imageAlt: "Warm-lit hotel room with a king bed and floor-to-ceiling city view at sunset",
    rating: 4.8,
    reviews: 412,
    packages: [
      { label: "3 Hours", hours: 3, pricePaise: 99900 },
      { label: "6 Hours", hours: 6, pricePaise: 149900 },
      { label: "Full Day", hours: 24, pricePaise: 249900 },
    ],
    amenities: ["wifi", "ac", "shower", "breakfast"],
    availability: { label: "Available now", tone: "available" },
    tags: ["hourly", "half-day", "full-day", "luxury"],
  },
  {
    id: "indigo-loft",
    name: "Indigo Loft Boutique",
    area: "Indiranagar",
    city: "Bengaluru",
    image: "/landing/boutique-room.webp",
    imageAlt: "Boutique hotel room with a colourful geometric mural behind the bed",
    rating: 4.7,
    reviews: 268,
    packages: [
      { label: "3 Hours", hours: 3, pricePaise: 84900 },
      { label: "6 Hours", hours: 6, pricePaise: 129900 },
      { label: "12 Hours", hours: 12, pricePaise: 189900 },
    ],
    amenities: ["wifi", "ac", "tv", "shower"],
    availability: { label: "Available now", tone: "available" },
    tags: ["hourly", "half-day", "budget"],
  },
  {
    id: "skyline-grand",
    name: "Skyline Grand Residency",
    area: "HITEC City",
    city: "Hyderabad",
    image: "/landing/hero-suite.webp",
    imageAlt: "Spacious executive suite with a work desk and night-time skyline view",
    rating: 4.9,
    reviews: 531,
    packages: [
      { label: "6 Hours", hours: 6, pricePaise: 219900 },
      { label: "12 Hours", hours: 12, pricePaise: 299900 },
      { label: "Full Day", hours: 24, pricePaise: 399900 },
    ],
    amenities: ["wifi", "ac", "parking", "breakfast"],
    availability: { label: "Only 3 rooms left", tone: "limited" },
    tags: ["half-day", "full-day", "luxury"],
  },
  {
    id: "transit-pods",
    name: "Aerocity Transit Pods",
    area: "Aerocity",
    city: "New Delhi",
    image: "/landing/rest-pod.webp",
    imageAlt: "Compact sleeping pod with soft ambient lighting and a climate control panel",
    rating: 4.6,
    reviews: 189,
    packages: [
      { label: "3 Hours", hours: 3, pricePaise: 59900 },
      { label: "6 Hours", hours: 6, pricePaise: 99900 },
    ],
    amenities: ["wifi", "ac", "shower"],
    availability: { label: "Available now", tone: "available" },
    tags: ["hourly", "budget"],
  },
];

export interface Testimonial {
  name: string;
  initials: string;
  role: string;
  rating: number;
  quote: string;
  booking: string;
  avatarClass: string;
}

export const TESTIMONIALS: Testimonial[] = [
  {
    name: "Ananya Rao",
    initials: "AR",
    role: "Product designer",
    rating: 5,
    quote:
      "My flight landed at 6 am and my meeting was at 2. I booked a 6-hour room in two minutes, slept, showered and walked in fresh.",
    booking: "6 Hours · Aerocity, New Delhi",
    avatarClass: "bg-[#ffd8b5] text-[#7a3a0c]",
  },
  {
    name: "Rohan Mehta",
    initials: "RM",
    role: "Sales consultant",
    rating: 5,
    quote:
      "I use Restigo between client visits. Clean rooms, a quiet desk and I only pay for the hours I actually need.",
    booking: "3 Hours · Bandra West, Mumbai",
    avatarClass: "bg-[#cfe3ff] text-[#173f7a]",
  },
  {
    name: "Fatima Sheikh",
    initials: "FS",
    role: "Travelling with family",
    rating: 4,
    quote:
      "Check-in was instant and the room was exactly like the photos. A full-day stay made our layover feel like a mini holiday.",
    booking: "Full Day · HITEC City, Hyderabad",
    avatarClass: "bg-[#dff5c4] text-[#2f5a0e]",
  },
];
