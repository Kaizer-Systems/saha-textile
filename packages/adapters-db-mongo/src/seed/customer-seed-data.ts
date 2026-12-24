import { Customer, formatPhoneNumber } from '@saha-textile/contracts';

/**
 * Local/dev seed customers for All Customers list QA (search + pagination).
 *
 * Target ~70 rows so pageSize 30 yields 3 pages. Idempotent upsert by `cus_seed_NNN` ids.
 * Varied names/emails/phones/statuses so tokenized `q` search is easy to exercise.
 */

const FIRST = [
	'Priya',
	'Anjali',
	'Meera',
	'Rohan',
	'Sneha',
	'Aarav',
	'Diya',
	'Kabir',
	'Isha',
	'Vikram',
	'Naina',
	'Arjun',
	'Kavya',
	'Sahil',
	'Tanya',
	'Neha',
	'Rahul',
	'Pooja',
	'Amit',
	'Sonia',
	'Dev',
	'Ritika',
	'Kunal',
	'Aditi',
	'Manish',
	'Shreya',
	'Nikhil',
	'Pallavi',
	'Gaurav',
	'Rhea',
	'Harsh',
	'Megha',
	'Yash',
	'Ananya',
	'Rajat',
	'Simran',
	'Varun',
	'Ira',
	'Mohit',
	'Sana',
];

const LAST = [
	'Sharma',
	'Gupta',
	'Roy',
	'Banerjee',
	'Mukherjee',
	'Das',
	'Sen',
	'Chatterjee',
	'Patel',
	'Khan',
	'Singh',
	'Verma',
	'Nair',
	'Iyer',
	'Reddy',
	'Joshi',
	'Malhotra',
	'Kapoor',
	'Bose',
	'Dutta',
];

/**
 * Sample places, each with its State as the country data names it: the State's code (`subdivisionCode`) and, as
 * India's rows carry, its GST State code. A saved address is checked again when it is used at checkout, so a sample
 * address has the shape a checked address has; a row with only a State's name is refused there.
 */
const CITIES: Array<{ city: string; state: string; stateCode: string; gstStateCode: string; postal: string }> = [
	{ city: 'Kolkata', state: 'West Bengal', stateCode: 'WB', gstStateCode: '19', postal: '700016' },
	{ city: 'Howrah', state: 'West Bengal', stateCode: 'WB', gstStateCode: '19', postal: '711101' },
	{ city: 'Mumbai', state: 'Maharashtra', stateCode: 'MH', gstStateCode: '27', postal: '400001' },
	{ city: 'Delhi', state: 'Delhi', stateCode: 'DL', gstStateCode: '07', postal: '110001' },
	{ city: 'Bengaluru', state: 'Karnataka', stateCode: 'KA', gstStateCode: '29', postal: '560001' },
	{ city: 'Chennai', state: 'Tamil Nadu', stateCode: 'TN', gstStateCode: '33', postal: '600001' },
	{ city: 'Hyderabad', state: 'Telangana', stateCode: 'TG', gstStateCode: '36', postal: '500001' },
	{ city: 'Pune', state: 'Maharashtra', stateCode: 'MH', gstStateCode: '27', postal: '411001' },
];

const STATUSES = ['active', 'active', 'active', 'pending', 'disabled', 'locked'] as const;

const SEED_COUNT = 70;

function pad(n: number): string {
	return String(n).padStart(3, '0');
}

function buildOne(index: number): Customer {
	const n = index + 1;
	const first = FIRST[index % FIRST.length]!;
	const last = LAST[Math.floor(index / FIRST.length) % LAST.length]!;
	const displayName = `${first} ${last}`;
	const slug = `${first}.${last}.${pad(n)}`.toLowerCase();
	const email = `${slug}@example.com`;
	const phoneTail = String(9000000000 + n).slice(0, 10);
	const phone = `+91${phoneTail}`;
	const mobile = { countryCallingCode: '91', number: phoneTail };
	const status = STATUSES[index % STATUSES.length]!;
	const place = CITIES[index % CITIES.length]!;
	const withAddress = index % 3 !== 2;

	return Customer.parse({
		id: `cus_seed_${pad(n)}`,
		email,
		emailVerified: status === 'active',
		phone,
		phoneVerified: index % 2 === 0,
		displayName,
		status,
		addresses: withAddress
			? [
					{
						id: `addr_seed_${pad(n)}`,
						label: index % 2 === 0 ? 'Home' : 'Office',
						fullName: displayName,
						line1: `${10 + (index % 90)} Sample Street`,
						...(index % 4 === 0 ? { line2: 'Near Market' } : {}),
						landmark: '',
						city: place.city,
						state: place.state,
						subdivisionCode: place.stateCode,
						gstStateCode: place.gstStateCode,
						postalCode: place.postal,
						country: 'IN',
						countryCode: 'IN',
						mobile,
						altMobile: null,
						phone: formatPhoneNumber(mobile),
						isDefault: true,
					},
				]
			: [],
		contacts: [],
		savedSizes: [],
		measurementProfiles: [],
		guestCartId: null,
	});
}

/** ~70 customers for three pages at table pageSize 30. */
export const seedCustomers: Customer[] = Array.from({ length: SEED_COUNT }, (_, i) => buildOne(i));
