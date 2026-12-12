const e = (obj) => Object.freeze(obj);

export const Role = e({ SUPER_ADMIN: 'super_admin', DRIVER: 'driver', CUSTOMER: 'customer' });
export const Language = e({ EN: 'en', TA: 'ta' });
export const AdminStatus = e({ ACTIVE: 'active', LOCKED: 'locked', INACTIVE: 'inactive' });
export const DriverVerificationStatus = e({
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
});
export const DriverAccountStatus = e({
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  INACTIVE: 'inactive',
});
export const DriverAvailabilityStatus = e({
  AVAILABLE: 'available',
  TEMPORARILY_UNAVAILABLE: 'temporarily_unavailable',
  ON_PICKUP: 'on_pickup',
  ON_RIDE: 'on_ride',
  BUSY: 'busy',
  OFFLINE: 'offline',
});
export const DocumentType = e({
  PROFILE_PHOTO: 'profile_photo',
  AUTO_PHOTO: 'auto_photo',
  LICENSE_PHOTO: 'license_photo',
  VEHICLE_RC: 'vehicle_rc',
  INSURANCE: 'insurance',
});
export const RideStatus = e({
  REQUESTED: 'requested',
  SEARCHING: 'searching',
  ACCEPTED: 'accepted',
  DRIVER_ARRIVING: 'driver_arriving',
  DRIVER_ARRIVED: 'driver_arrived',
  STARTED: 'started',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
});
export const PaymentStatus = e({
  PENDING: 'pending',
  PAID: 'paid',
  FAILED: 'failed',
  REFUNDED: 'refunded',
  CANCELLED: 'cancelled',
});
export const PaymentMethod = e({ CASH: 'cash', UPI: 'upi', ONLINE: 'online' });
export const RideRequestStatus = e({
  PENDING: 'pending',
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
});
export const RatingTarget = e({ DRIVER: 'driver', CUSTOMER: 'customer' });
export const ComplaintStatus = e({
  OPEN: 'open',
  IN_PROGRESS: 'in_progress',
  RESOLVED: 'resolved',
  ESCALATED: 'escalated',
  CLOSED: 'closed',
});
export const NotificationAudience = e({
  ALL_DRIVERS: 'all_drivers',
  SELECTED_DRIVERS: 'selected_drivers',
  CUSTOMERS: 'customers',
  EMERGENCY: 'emergency',
});
export const NotificationCategory = e({
  NEW_RIDE: 'new_ride',
  RIDE_STATUS: 'ride_status',
  PAYMENT: 'payment',
  ADMIN_ANNOUNCEMENT: 'admin_announcement',
  APPROVAL: 'approval',
  EMERGENCY: 'emergency',
  PROMO: 'promo',
  COMPLAINT: 'complaint',
});
export const ReportType = e({
  DAILY: 'daily',
  WEEKLY: 'weekly',
  MONTHLY: 'monthly',
  DRIVER: 'driver',
  CUSTOMER: 'customer',
  RIDE: 'ride',
  REVENUE: 'revenue',
  PAYMENT: 'payment',
  CANCELLATION: 'cancellation',
  DISTANCE: 'distance',
});
export const SosStatus = e({ ACTIVE: 'active', RESOLVED: 'resolved', CANCELLED: 'cancelled' });
export const SavedPlaceLabel = e({ HOME: 'home', OFFICE: 'office', OTHER: 'other' });

export const TERMINAL_RIDE_STATUSES = new Set([
  RideStatus.COMPLETED,
  RideStatus.CANCELLED,
  RideStatus.FAILED,
]);

/** Statuses in which a driver is actively serving a ride. */
export const ACTIVE_RIDE_STATUSES = Object.freeze([
  RideStatus.ACCEPTED,
  RideStatus.DRIVER_ARRIVING,
  RideStatus.DRIVER_ARRIVED,
  RideStatus.STARTED,
]);

export const ALLOWED_RIDE_TRANSITIONS = {
  [RideStatus.REQUESTED]: new Set([RideStatus.SEARCHING, RideStatus.CANCELLED, RideStatus.FAILED]),
  [RideStatus.SEARCHING]: new Set([RideStatus.ACCEPTED, RideStatus.CANCELLED, RideStatus.FAILED]),
  [RideStatus.ACCEPTED]: new Set([RideStatus.DRIVER_ARRIVING, RideStatus.CANCELLED]),
  [RideStatus.DRIVER_ARRIVING]: new Set([RideStatus.DRIVER_ARRIVED, RideStatus.CANCELLED]),
  [RideStatus.DRIVER_ARRIVED]: new Set([RideStatus.STARTED, RideStatus.CANCELLED]),
  [RideStatus.STARTED]: new Set([RideStatus.COMPLETED, RideStatus.CANCELLED]),
  [RideStatus.COMPLETED]: new Set(),
  [RideStatus.CANCELLED]: new Set(),
  [RideStatus.FAILED]: new Set(),
};
