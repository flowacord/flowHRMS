/**
 * Fixed lists the forms offer and the schemas check against. Plain data,
 * so the website, the app and the API all choose from the same options.
 * (The website re-exports these from its own modules for older imports.)
 */

/** Indian industries and trades, grouped the way owners describe themselves. */
export const INDUSTRIES = [
  "Retail — kirana / general store",
  "Retail — supermarket / departmental store",
  "Retail — mobile & electronics",
  "Retail — pharmacy / chemist",
  "Retail — footwear & fashion",
  "Showroom / outlet",
  "Wholesale / distribution",
  "Stockist / C&F agent",
  "Import / export",
  "E-commerce seller",
  "Manufacturing — engineering / fabrication",
  "Manufacturing — food processing",
  "Manufacturing — plastics / packaging",
  "Manufacturing — chemicals / pharma",
  "Manufacturing — furniture / wood",
  "Textiles / garments",
  "Handloom / handicrafts",
  "Jewellery / gold & silver",
  "Printing / publishing",
  "Books & stationery",
  "Restaurant / dhaba / sweet shop",
  "Bakery / caterer / cloud kitchen",
  "Hotel / guest house / resort",
  "Travel agency / tour operator",
  "Logistics / transport / fleet",
  "Courier / delivery",
  "Warehousing / cold storage",
  "Construction / contractor",
  "Real estate / builder",
  "Interior / architecture",
  "Electrical / plumbing / AC services",
  "Security services",
  "Facility management / housekeeping",
  "Manpower / staffing agency",
  "Automobile dealer / showroom",
  "Garage / service station",
  "Petrol pump / fuel station",
  "Hospital / nursing home",
  "Clinic / diagnostic lab",
  "School",
  "College / coaching / training institute",
  "IT services / software",
  "BPO / call centre",
  "Digital marketing / advertising",
  "CA / accounting / tax firm",
  "Legal / consulting",
  "Finance / NBFC / insurance agency",
  "Agriculture / farm",
  "Agri-inputs / seeds / fertiliser dealer",
  "Dairy / poultry / fisheries",
  "Mining / quarry / brick kiln",
  "Salon / spa / beauty",
  "Gym / fitness / sports",
  "Event management / wedding services",
  "Photography / studio",
  "Laundry / dry cleaning",
  "Cinema / entertainment",
  "NGO / trust / religious institution",
  "Government contractor / PSU vendor",
  "Other",
] as const;

export const STATES_AND_UTS = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
] as const;

export type IndianState = (typeof STATES_AND_UTS)[number];

/** What the registrant does in the company. All become its Owner in FlowHRMS. */
export const SIGNUP_ROLES = [
  "Owner / Proprietor",
  "Partner / Director",
  "Manager",
  "HR / Admin",
  "Accountant",
  "Other",
] as const;

export const HEARD_FROM = [
  "Google search",
  "Friend or family",
  "Social media (Facebook, Instagram, LinkedIn)",
  "YouTube",
  "WhatsApp",
  "My CA / accountant",
  "Flowacord team",
  "Other",
] as const;

/** Blood groups offered on the employee form (printed on the ID card). */
export const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
export type BloodGroup = (typeof BLOOD_GROUPS)[number];

/** How someone is employed. */
export const EMPLOYMENT_TYPES = [
  "FULL_TIME",
  "PART_TIME",
  "CONTRACT",
  "TEMPORARY",
  "APPRENTICE",
] as const;

/** Timezones a tenant may choose. Storage is always UTC. */
export const TIMEZONES = [
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Singapore",
  "UTC",
] as const;
