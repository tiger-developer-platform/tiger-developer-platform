/*
 * Postman's {{$random…}} variables, so that imported requests work as they
 * are. The values have Postman's formats; the words are a small set of our own.
 */

const words = (text: string) => text.split(' ');
const phrases = (text: string) => text.split('|');

const int = (min: number, max: number) => min + Math.floor(Math.random() * (max - min + 1));
const pick = <T>(list: readonly T[]): T => list[int(0, list.length - 1)];
const times = (count: number, make: () => string, separator = '') => Array.from({ length: count }, make).join(separator);
const chars = (alphabet: string, count: number) => times(count, () => alphabet[int(0, alphabet.length - 1)]);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const DIGITS = '0123456789';
const HEX = `${DIGITS}abcdef`;
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();

const FIRST_NAMES = words('Ada Alan Amira Carlos Chloe Daniel Elif Emma Felix Grace Hugo Ines Jonas Kenji Lena Lucas Maya Mert Nora Omar Priya Sofia Thomas Zeynep');
const LAST_NAMES = words('Adams Berg Costa Demir Evans Fischer Garcia Hughes Ito Jensen Kaya Lopez Martin Novak Olsen Patel Reed Rossi Schmidt Silva Turner Walker Yilmaz Young');
const CITIES = phrases('Amsterdam|Ankara|Berlin|Chicago|Dublin|Istanbul|Lisbon|London|Madrid|New York|Oslo|Paris|Prague|Rome|Seattle|Sydney|Tokyo|Toronto|Vienna|Warsaw');
const COUNTRIES = phrases('Australia|Austria|Brazil|Canada|France|Germany|India|Ireland|Italy|Japan|Netherlands|Norway|Poland|Portugal|Spain|Turkey|United Kingdom|United States');
const COUNTRY_CODES = words('AU AT BR CA FR DE IN IE IT JP NL NO PL PT ES TR GB US');
const COLORS = phrases('red|green|blue|yellow|orange|purple|teal|magenta|cyan|indigo|olive|silver|gold|sky blue');
const ADJECTIVES = words('digital open virtual wireless primary optical neural online mobile redundant solid cross-platform back-end haptic');
const NOUNS = words('system panel program protocol driver array sensor card interface matrix port application bandwidth firewall');
const VERBS = words('parse copy index compress program connect transmit calculate navigate generate override quantify bypass input');
const ING_VERBS = words('parsing copying indexing compressing programming connecting transmitting calculating navigating generating overriding quantifying');
const ABBREVIATIONS = words('TCP HTTP SDD RAM GB CSS SSL AGP SQL FTP PCI AI ADP RSS XML EXE COM HDD THX SMTP SMS USB PNG SAS IB SCSI JSON XSS JBOD');
const LOREM = words('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud');
const COMPANY_SUFFIXES = words('Inc Group LLC');
const BS_VERBS = words('deliver scale integrate streamline optimize enable leverage transform');
const BS_ADJECTIVES = words('scalable real-time cross-platform seamless innovative global user-centric robust');
const BS_NOUNS = words('platforms solutions networks services channels interfaces markets experiences');
const CATCH_ADJECTIVES = words('adaptive automated balanced configurable intuitive managed progressive secured');
const CATCH_DESCRIPTORS = words('asynchronous dynamic global modular multi-tasking responsive scalable systematic');
const CATCH_NOUNS = words('ability alliance architecture capacity framework interface toolset workforce');
const JOB_AREAS = words('Accounts Branding Communications Data Infrastructure Marketing Mobility Operations Quality Research Security Usability');
const JOB_DESCRIPTORS = words('Chief Corporate Customer Direct District Global International Lead National Principal Regional Senior');
const JOB_TYPES = words('Administrator Analyst Architect Assistant Coordinator Designer Developer Director Engineer Manager Officer Specialist');
const PRODUCTS = words('Bacon Ball Bike Car Chair Cheese Computer Gloves Hat Keyboard Mouse Pants Shirt Shoes Soap Table Towels');
const PRODUCT_ADJECTIVES = words('Awesome Ergonomic Fantastic Generic Gorgeous Handcrafted Handmade Incredible Practical Refined Rustic Sleek Small');
const MATERIALS = words('Concrete Cotton Fresh Frozen Granite Metal Plastic Rubber Soft Steel Wooden');
const DEPARTMENTS = words('Automotive Baby Beauty Books Clothing Computers Electronics Garden Grocery Health Home Movies Music Outdoors Shoes Sports Tools Toys');
const CURRENCIES = [
  ['USD', 'US Dollar', '$'],
  ['EUR', 'Euro', '€'],
  ['GBP', 'Pound Sterling', '£'],
  ['TRY', 'Turkish Lira', '₺'],
  ['JPY', 'Yen', '¥'],
  ['CHF', 'Swiss Franc', 'CHF'],
  ['CAD', 'Canadian Dollar', '$'],
];
const FILE_TYPES = [
  ['audio', 'mp3', 'audio/mpeg'],
  ['application', 'pdf', 'application/pdf'],
  ['application', 'json', 'application/json'],
  ['application', 'zip', 'application/zip'],
  ['image', 'png', 'image/png'],
  ['image', 'jpg', 'image/jpeg'],
  ['text', 'csv', 'text/csv'],
  ['text', 'html', 'text/html'],
  ['video', 'mp4', 'video/mp4'],
];
const DIRECTORIES = words('/bin /etc /home /home/user /lib /media /opt /tmp /usr /usr/local/bin /usr/share /var/log');
const LOCALES = words('ar de en es fr it ja ko nl pl pt ru tr zh');
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
];

const firstName = () => pick(FIRST_NAMES);
const lastName = () => pick(LAST_NAMES);
const word = () => pick(LOREM);
const lorem = (count: number) => times(count, word, ' ');
const sentence = () => `${capital(lorem(int(4, 9)))}.`;
const paragraph = () => times(int(3, 5), sentence, ' ');
const userName = () => `${firstName()}${pick(['.', '_', ''])}${lastName()}${int(1, 99)}`;
/** Unlike Postman's, never at a real mail provider: a test must not write to a stranger. */
const email = () => `${userName()}@example.${pick(['com', 'net', 'org'])}`;
const domainWord = () => lastName().toLowerCase();
const suffix = () => pick(words('com net org info biz io'));
const domain = () => `${domainWord()}.${suffix()}`;
const phone = () => `${int(200, 999)}-${int(200, 999)}-${chars(DIGITS, 4)}`;
const street = () => `${lastName()} ${pick(words('Avenue Court Drive Lane Road Square Street Way'))}`;
const fileWord = () => `${pick(NOUNS)}_${pick(ADJECTIVES)}`;
const commonType = () => pick(FILE_TYPES);
const day = 86_400_000;
const date = (from: number, to: number) => new Date(Date.now() + from * day + Math.random() * (to - from) * day).toString();
const image = (kind?: string) => () => `https://loremflickr.com/640/480${kind ? `/${kind}` : ''}`;
const catchPhrase = () => `${capital(pick(CATCH_ADJECTIVES))} ${pick(CATCH_DESCRIPTORS)} ${pick(CATCH_NOUNS)}`;
const bs = () => `${pick(BS_VERBS)} ${pick(BS_ADJECTIVES)} ${pick(BS_NOUNS)}`;
const bic = () => `${chars(UPPER, 4)}${pick(COUNTRY_CODES)}${chars(UPPER + DIGITS, 2)}`;

/** A German-format IBAN with valid check digits. */
function iban(): string {
  const account = chars(DIGITS, 18);
  // "DE00" moved to the end, letters as numbers (D = 13, E = 14).
  const check = 98n - (BigInt(`${account}131400`) % 97n);
  return `DE${String(check).padStart(2, '0')}${account}`;
}

/** Generators by name, without the "$random" prefix. */
export const SAMPLE_DATA: Record<string, () => string> = {
  UUID: () => crypto.randomUUID(),
  AlphaNumeric: () => chars(LOWER + DIGITS, 1),
  Boolean: () => String(Math.random() < 0.5),
  Color: () => pick(COLORS),
  HexColor: () => `#${chars(HEX, 6)}`,
  Abbreviation: () => pick(ABBREVIATIONS),

  IP: () => times(4, () => String(int(1, 254)), '.'),
  IPV6: () => times(8, () => chars(HEX, 4), ':'),
  MACAddress: () => times(6, () => chars(HEX, 2), ':'),
  Password: () => chars(LOWER + UPPER + DIGITS, 15),
  Locale: () => pick(LOCALES),
  UserAgent: () => pick(USER_AGENTS),
  Protocol: () => pick(['http', 'https']),
  Semver: () => times(3, () => String(int(0, 9)), '.'),

  FirstName: firstName,
  LastName: lastName,
  FullName: () => `${firstName()} ${lastName()}`,
  NamePrefix: () => pick(words('Dr. Miss Mr. Mrs. Ms.')),
  NameSuffix: () => pick(words('I II III IV Jr. Sr. PhD MD')),
  JobArea: () => pick(JOB_AREAS),
  JobDescriptor: () => pick(JOB_DESCRIPTORS),
  JobTitle: () => `${pick(JOB_DESCRIPTORS)} ${pick(JOB_AREAS)} ${pick(JOB_TYPES)}`,
  JobType: () => pick(JOB_TYPES),

  PhoneNumber: phone,
  PhoneNumberExt: () => `${int(10, 99)}-${phone()}`,
  City: () => pick(CITIES),
  StreetName: street,
  StreetAddress: () => `${int(1, 9999)} ${street()}`,
  Country: () => pick(COUNTRIES),
  CountryCode: () => pick(COUNTRY_CODES),
  Latitude: () => (Math.random() * 180 - 90).toFixed(4),
  Longitude: () => (Math.random() * 360 - 180).toFixed(4),

  AvatarImage: () => `https://i.pravatar.cc/150?img=${int(1, 70)}`,
  ImageUrl: image(),
  AbstractImage: image('abstract'),
  AnimalsImage: image('animals'),
  BusinessImage: image('business'),
  CatsImage: image('cats'),
  CityImage: image('city'),
  FoodImage: image('food'),
  NightlifeImage: image('nightlife'),
  FashionImage: image('fashion'),
  PeopleImage: image('people'),
  NatureImage: image('nature'),
  SportsImage: image('sports'),
  TransportImage: image('transport'),
  ImageDataUri: () => `data:image/svg+xml;charset=UTF-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="100%" height="100%" fill="grey"/></svg>')}`,

  BankAccount: () => chars(DIGITS, 8),
  BankAccountName: () => `${pick(phrases('Checking|Savings|Investment|Money Market|Home Loan|Credit Card'))} Account`,
  CreditCardMask: () => chars(DIGITS, 4),
  BankAccountBic: bic,
  BankAccountIban: iban,
  TransactionType: () => pick(words('deposit invoice payment withdrawal')),
  CurrencyCode: () => pick(CURRENCIES)[0],
  CurrencyName: () => pick(CURRENCIES)[1],
  CurrencySymbol: () => pick(CURRENCIES)[2],
  Bitcoin: () => `${pick(['1', '3'])}${chars('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', int(26, 33))}`,

  CompanyName: () => `${lastName()} ${pick(COMPANY_SUFFIXES)}`,
  CompanySuffix: () => pick(COMPANY_SUFFIXES),
  Bs: bs,
  BsAdjective: () => pick(BS_ADJECTIVES),
  BsBuzz: () => pick(BS_VERBS),
  BsNoun: () => pick(BS_NOUNS),
  CatchPhrase: catchPhrase,
  CatchPhraseAdjective: () => pick(CATCH_ADJECTIVES),
  CatchPhraseDescriptor: () => pick(CATCH_DESCRIPTORS),
  CatchPhraseNoun: () => pick(CATCH_NOUNS),

  DatabaseColumn: () => pick(words('id title name email phone token group category password comment avatar status createdAt updatedAt')),
  DatabaseType: () => pick(words('int varchar text date datetime tinyint time timestamp smallint decimal float boolean')),
  DatabaseCollation: () => pick(words('utf8_unicode_ci utf8_general_ci utf8_bin ascii_bin ascii_general_ci cp1250_bin')),
  DatabaseEngine: () => pick(words('InnoDB MyISAM MEMORY CSV BLACKHOLE ARCHIVE')),

  DateFuture: () => date(1, 365),
  DatePast: () => date(-365, -1),
  DateRecent: () => date(-1, 0),
  Weekday: () => pick(words('Monday Tuesday Wednesday Thursday Friday Saturday Sunday')),
  Month: () => pick(words('January February March April May June July August September October November December')),

  DomainName: domain,
  DomainSuffix: suffix,
  DomainWord: domainWord,
  Email: email,
  ExampleEmail: email,
  UserName: userName,
  Url: () => `https://${domain()}`,

  FileName: () => `${fileWord()}.${commonType()[1]}`,
  FileType: () => commonType()[0],
  FileExt: () => commonType()[1],
  CommonFileName: () => `${fileWord()}.${commonType()[1]}`,
  CommonFileType: () => commonType()[0],
  CommonFileExt: () => commonType()[1],
  FilePath: () => `${pick(DIRECTORIES)}/${fileWord()}.${commonType()[1]}`,
  DirectoryPath: () => pick(DIRECTORIES),
  MimeType: () => commonType()[2],

  Price: () => (Math.random() * 1000).toFixed(2),
  Product: () => pick(PRODUCTS),
  ProductAdjective: () => pick(PRODUCT_ADJECTIVES),
  ProductMaterial: () => pick(MATERIALS),
  ProductName: () => `${pick(PRODUCT_ADJECTIVES)} ${pick(MATERIALS)} ${pick(PRODUCTS)}`,
  Department: () => pick(DEPARTMENTS),

  Noun: () => pick(NOUNS),
  Verb: () => pick(VERBS),
  IngVerb: () => pick(ING_VERBS),
  Adjective: () => pick(ADJECTIVES),
  Word: () => pick([...NOUNS, ...VERBS, ...ADJECTIVES]),
  Words: () => times(3, () => pick([...NOUNS, ...VERBS, ...ADJECTIVES]), ' '),
  Phrase: () => `We need to ${pick(VERBS)} the ${pick(ADJECTIVES)} ${pick(ABBREVIATIONS)} ${pick(NOUNS)}!`,

  LoremWord: word,
  LoremWords: () => lorem(3),
  LoremSentence: sentence,
  LoremSentences: () => times(int(2, 6), sentence, ' '),
  LoremParagraph: paragraph,
  LoremParagraphs: () => times(3, paragraph, '\n'),
  LoremText: paragraph,
  LoremSlug: () => times(3, word, '-'),
  LoremLines: () => times(int(1, 5), sentence, '\n'),
};
