// ─── Araç Kiralama Preview demo data: two FICTIONAL rental firms, rental cars only ───────────────────────────
// Read by scripts/seed-araclar-preview.mjs (writer) and scripts/test-rental-photos.mjs (offline constraint check).
// Everything here is invented: names, +9000000000xx numbers, text. is_demo = true means dealers_demo_never_active (20261255)
// keeps the firm out of production for good; no partner number, no ops row (the seed never touches private.rental_firm_ops).
//
// Firm 1 is the old "ADA Test Oto" row converted in place (same id), and its six old cars keep their ids and photos but
// are rewritten as RENTAL cars, so no seeded sale car survives anywhere. Firm 2 is new.
export const FIRM_1 = '6a1f3c5e-7b9d-4e2f-8a10-c3e5a7b9d100'
export const FIRM_2 = '6a1f3c5e-7b9d-4e2f-8a10-c3e5a7b9d101'
export const PHOTO_DIR = 'partner/ada-test-oto'   // unchanged from the first seed, so re-runs and the old photo rows line up

const T = {
  description: {
    English: 'Demo firm for ADA Preview. A small, friendly fleet with airport pick-up and clear prices.',
    Turkish: 'ADA Preview için demo firma. Havalimanı teslimi ve net fiyatlarla küçük, güler yüzlü bir filo.',
    Arabic: 'شركة تجريبية لمعاينة ADA. أسطول صغير ودود مع الاستلام من المطار وأسعار واضحة.',
    Russian: 'Демо-фирма для ADA Preview. Небольшой дружелюбный автопарк, встреча в аэропорту и понятные цены.',
    Greek: 'Επιδεικτική εταιρεία για το ADA Preview. Μικρός, φιλικός στόλος με παραλαβή από το αεροδρόμιο και σαφείς τιμές.',
    French: "Société de démonstration pour ADA Preview. Une petite flotte sympathique, prise en charge à l'aéroport et prix clairs.",
    Spanish: 'Empresa de demostración para ADA Preview. Una flota pequeña y amable, con recogida en el aeropuerto y precios claros.',
    German: 'Demo-Firma für ADA Preview. Eine kleine, freundliche Flotte mit Abholung am Flughafen und klaren Preisen.',
    Persian: 'شرکت نمایشی برای ADA Preview. ناوگانی کوچک و صمیمی با تحویل در فرودگاه و قیمت‌های روشن.',
  },
  pickup_points: {
    English: 'Ercan Airport arrivals hall, Kyrenia harbour, or your hotel.',
    Turkish: 'Ercan Havalimanı geliş salonu, Girne limanı veya oteliniz.',
    Arabic: 'صالة الوصول في مطار أرجان أو ميناء كيرينيا أو فندقك.',
    Russian: 'Зал прилёта аэропорта Эрджан, порт Кирении или ваш отель.',
    Greek: 'Αίθουσα αφίξεων του αεροδρομίου Ερκάν, λιμάνι της Κερύνειας ή το ξενοδοχείο σας.',
    French: "Hall des arrivées de l'aéroport d'Ercan, port de Kyrenia ou votre hôtel.",
    Spanish: 'Sala de llegadas del aeropuerto de Ercan, puerto de Kyrenia o tu hotel.',
    German: 'Ankunftshalle des Flughafens Ercan, Hafen von Kyrenia oder Ihr Hotel.',
    Persian: 'سالن ورودی فرودگاه ارجان، بندر کرینیا یا هتل شما.',
  },
  hours: {
    English: 'Every day 08:00–20:00.',
    Turkish: 'Her gün 08:00–20:00.',
    Arabic: 'كل يوم من 08:00 إلى 20:00.',
    Russian: 'Ежедневно с 08:00 до 20:00.',
    Greek: 'Καθημερινά 08:00–20:00.',
    French: 'Tous les jours de 08h00 à 20h00.',
    Spanish: 'Todos los días de 08:00 a 20:00.',
    German: 'Täglich 08:00–20:00 Uhr.',
    Persian: 'هر روز از ۰۸:۰۰ تا ۲۰:۰۰.',
  },
  long_term_note: {
    English: 'Monthly rentals available: ask for a long-term price.',
    Turkish: 'Aylık kiralama mümkün: uzun dönem fiyatı için sorun.',
    Arabic: 'الإيجار الشهري متاح: اسأل عن سعر المدة الطويلة.',
    Russian: 'Возможна аренда на месяц: спросите цену на длительный срок.',
    Greek: 'Διατίθεται μηνιαία ενοικίαση: ζητήστε τιμή μακράς διάρκειας.',
    French: 'Location au mois possible : demandez un tarif longue durée.',
    Spanish: 'Alquiler mensual disponible: pide un precio de larga duración.',
    German: 'Monatsmiete möglich: Fragen Sie nach einem Langzeitpreis.',
    Persian: 'اجارهٔ ماهانه ممکن است: قیمت بلندمدت را بپرسید.',
  },
  student_note: {
    English: 'Students get 10% off with a valid student card.',
    Turkish: 'Geçerli öğrenci kartıyla öğrencilere %10 indirim.',
    Arabic: 'خصم 10% للطلاب ببطاقة طالب سارية.',
    Russian: 'Студентам скидка 10% по действующему студенческому билету.',
    Greek: 'Έκπτωση 10% για φοιτητές με έγκυρη φοιτητική ταυτότητα.',
    French: "10 % de réduction pour les étudiants avec une carte d'étudiant valide.",
    Spanish: '10 % de descuento para estudiantes con carné vigente.',
    German: '10 % Rabatt für Studierende mit gültigem Studierendenausweis.',
    Persian: '۱۰٪ تخفیف برای دانشجویان با کارت دانشجویی معتبر.',
  },
  deposit_note: {
    English: 'A refundable deposit is held on a card and released when the car returns undamaged.',
    Turkish: 'İade edilebilir depozito kartta bloke edilir, araç hasarsız dönünce serbest bırakılır.',
    Arabic: 'يُحجز مبلغ تأمين قابل للاسترداد على البطاقة ويُفرج عنه عند إعادة السيارة دون أضرار.',
    Russian: 'Возвращаемый депозит блокируется на карте и снимается, когда автомобиль возвращён без повреждений.',
    Greek: 'Επιστρεφόμενη εγγύηση δεσμεύεται στην κάρτα και αποδεσμεύεται όταν το αυτοκίνητο επιστραφεί χωρίς ζημιές.',
    French: 'Une caution remboursable est bloquée sur la carte et libérée au retour du véhicule sans dommage.',
    Spanish: 'Se retiene una fianza reembolsable en la tarjeta y se libera al devolver el coche sin daños.',
    German: 'Eine rückzahlbare Kaution wird auf der Karte reserviert und bei schadenfreier Rückgabe freigegeben.',
    Persian: 'یک ودیعهٔ قابل استرداد روی کارت مسدود می‌شود و با بازگرداندن خودرو بدون خسارت آزاد می‌شود.',
  },
  insurance_note: {
    English: 'Basic insurance is included. Full cover is optional.',
    Turkish: 'Temel sigorta dahildir. Tam kapsam isteğe bağlıdır.',
    Arabic: 'التأمين الأساسي مشمول. التغطية الكاملة اختيارية.',
    Russian: 'Базовая страховка включена. Полное покрытие по желанию.',
    Greek: 'Η βασική ασφάλιση περιλαμβάνεται. Η πλήρης κάλυψη είναι προαιρετική.',
    French: "L'assurance de base est incluse. La couverture complète est en option.",
    Spanish: 'El seguro básico está incluido. La cobertura total es opcional.',
    German: 'Die Basisversicherung ist inklusive. Der Vollschutz ist optional.',
    Persian: 'بیمهٔ پایه شامل است. پوشش کامل اختیاری است.',
  },
  extras: {
    English: 'Child seat, GPS, additional driver (extra fee).',
    Turkish: 'Çocuk koltuğu, GPS, ek sürücü (ek ücret).',
    Arabic: 'مقعد أطفال وجهاز ملاحة وسائق إضافي (برسوم إضافية).',
    Russian: 'Детское кресло, навигатор, дополнительный водитель (за доплату).',
    Greek: 'Παιδικό κάθισμα, GPS, επιπλέον οδηγός (με επιπλέον χρέωση).',
    French: 'Siège enfant, GPS, conducteur supplémentaire (en supplément).',
    Spanish: 'Silla infantil, GPS, conductor adicional (con coste extra).',
    German: 'Kindersitz, Navi, zusätzlicher Fahrer (gegen Aufpreis).',
    Persian: 'صندلی کودک، مسیریاب و راننده اضافی (با هزینهٔ اضافه).',
  },
  drive_area: {
    English: 'All of North Cyprus. Crossing to the south is not allowed.',
    Turkish: 'Tüm Kuzey Kıbrıs. Güneye geçiş yasaktır.',
    Arabic: 'كل شمال قبرص. يُمنع العبور إلى الجنوب.',
    Russian: 'Весь Северный Кипр. Въезд на юг острова запрещён.',
    Greek: 'Όλη η Βόρεια Κύπρος. Δεν επιτρέπεται η διέλευση προς το νότο.',
    French: 'Tout le nord de Chypre. Passage vers le sud interdit.',
    Spanish: 'Todo el norte de Chipre. No se permite cruzar al sur.',
    German: 'Ganz Nordzypern. Die Fahrt in den Süden ist nicht erlaubt.',
    Persian: 'تمام شمال قبرس. عبور به جنوب مجاز نیست.',
  },
  ada_offer: {
    English: 'Free child seat for ADA users.',
    Turkish: 'ADA kullanıcılarına ücretsiz çocuk koltuğu.',
    Arabic: 'مقعد أطفال مجاني لمستخدمي ADA.',
    Russian: 'Бесплатное детское кресло для пользователей ADA.',
    Greek: 'Δωρεάν παιδικό κάθισμα για χρήστες του ADA.',
    French: "Siège enfant offert aux utilisateurs d'ADA.",
    Spanish: 'Silla infantil gratis para usuarios de ADA.',
    German: 'Kostenloser Kindersitz für ADA-Nutzer.',
    Persian: 'صندلی کودک رایگان برای کاربران ADA.',
  },
  ada_offer_claim: {
    English: 'Show the ADA app when you pick up the car.',
    Turkish: 'Aracı teslim alırken ADA uygulamasını gösterin.',
    Arabic: 'أظهر تطبيق ADA عند استلام السيارة.',
    Russian: 'Покажите приложение ADA при получении автомобиля.',
    Greek: 'Δείξτε την εφαρμογή ADA κατά την παραλαβή του αυτοκινήτου.',
    French: "Montrez l'application ADA lors de la prise du véhicule.",
    Spanish: 'Enseña la app ADA al recoger el coche.',
    German: 'Zeigen Sie bei der Abholung die ADA-App.',
    Persian: 'هنگام تحویل خودرو برنامهٔ ADA را نشان دهید.',
  },
}
export const LANGUAGES = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
export const FIELDS = Object.keys(T)
// { Language: { field: text } } for the given fields in the given languages.
const i18n = (fields, langs = LANGUAGES) => Object.fromEntries(langs.map(l => [l, Object.fromEntries(fields.map(f => [f, T[f][l]]))]))

export const FIRMS = [
  { // every firm-page field filled, in all nine languages
    id: FIRM_1, slug: 'demo-preview-1', name: 'DEMO Akdeniz Rent a Car',
    phone: '+900000000001', whatsapp: '+900000000001', region: 'kyrenia', area: 'alsancak', website: 'https://demo.example',
    logo_path: null, is_rental_company: true, is_active: false, is_demo: true, is_founding: true, sort_rank: 100,
    profile_i18n: i18n(FIELDS), airport_delivery: true, airport_fee: 15, desk_languages: ['Turkish', 'English', 'Russian'],
    min_days: 2, min_age: 21, min_licence_years: 2, deposit_amount: 150, excess_amount: 300, currency: 'GBP',
    payment_methods: ['cash', 'card', 'bank_transfer'],
  },
  { // sparse: a name, a phone, one line of text; everything else empty so the app hides it
    id: FIRM_2, slug: 'demo-preview-2', name: 'DEMO Mini Kiralama',
    phone: '+900000000002', whatsapp: null, region: 'famagusta', area: null, website: null,
    logo_path: null, is_rental_company: true, is_active: false, is_demo: true, is_founding: false, sort_rank: 200,
    profile_i18n: i18n(['description'], ['English', 'Turkish']), airport_delivery: null, airport_fee: null, desk_languages: ['Turkish'],
    min_days: null, min_age: null, min_licence_years: null, deposit_amount: null, excess_amount: null, currency: null, payment_methods: null,
  },
]

const NOTE = 'ADA Preview demo aracı: gerçek bir araç değildir.'
const car = (id, dealer, ref, o, photos) => ({
  row: { id, source: 'dealer', intent: 'rent', dealer_id: dealer, external_id: ref, owner_id: null, status: 'active', published_at: '2026-12-03T12:00:00Z',
    contact_phone: null, whatsapp: null, description: NOTE, price: null, price_per_day: null, season_rates: null, ...o },
  photos,
})
// Ids and photos are the first seed's, so the old sale rows are overwritten in place (intent 'rent', price null).
export const CARS = [
  car('0c2e4a6b-8d1f-4a3c-9e50-b1d3f5a7c901', FIRM_1, 'c1', { make: 'Toyota', model: 'Yaris Hybrid', year: 2021, km: 28500, fuel: 'hybrid', gearbox: 'automatic', body_type: 'hatchback', colour: 'white', steering: 'right', seats: 5, price_per_day: 35, currency: 'GBP', region: 'kyrenia', area: 'alsancak',
    season_rates: [{ from: '06-01', to: '09-15', price_per_day: 48 }, { from: '12-20', to: '01-05', price_per_day: 42 }] },
    ['3c1e2f6a-6b7d-4f0e-9a51-0e7c2b8d4a01']),
  car('2e4a6c8d-0f3b-4c5e-9a72-d3f5b7c9e003', FIRM_1, 'c2', { make: 'Hyundai', model: 'Tucson', year: 2017, km: 74000, fuel: 'diesel', gearbox: 'automatic', body_type: 'suv', colour: 'silver', steering: 'left', seats: 5, price_per_day: 45, currency: 'GBP', region: 'famagusta', area: 'merkez' },
    ['a8c0e2f4-6b1d-4c3e-9f58-7a8b9c0d1e06']),
  car('3f5b7d9e-1a4c-4d6f-8b83-e4a6c8d0f104', FIRM_1, 'c3', { make: 'Volkswagen', model: 'Golf 1.4', year: 2003, km: 210000, fuel: 'petrol', gearbox: 'manual', body_type: 'hatchback', colour: 'silver', steering: 'right', seats: 5, price_per_day: 22, currency: 'GBP', region: 'kyrenia', area: 'bogaz' },
    ['2f4b6d8a-0c1e-4a3b-8d59-3e4f5a6b7c07', 'c6e8a0b2-4d1f-4e3a-9b60-8c9d0e1f2a08']),
  car('4a6c8e0f-2b5d-4e7a-9c94-f5b7d9e1a205', FIRM_1, 'c4', { make: 'Toyota', model: 'Yaris Cross Hybrid', year: 2022, km: 18000, fuel: 'hybrid', gearbox: 'automatic', body_type: 'suv', colour: 'white', steering: 'right', seats: 5, price_per_day: 1950, currency: 'TRY', region: 'nicosia', area: 'cihangir' },
    ['e0a2c4e6-8b1d-4f3c-a761-4d5e6f7a8b09', '4b6d8f0a-2c1e-4b3d-8e62-9f0a1b2c3d10']),
  // Firm 2 (sparse): one car with no price at all ("Fiyat için arayın"), one with a day price in TRY.
  car('1d3f5b7c-9e2a-4b4d-8f61-c2e4a6b8d902', FIRM_2, 'c1', { make: 'Mercedes-Benz', model: 'C 200', year: 1995, km: null, fuel: 'petrol', gearbox: 'automatic', body_type: 'sedan', colour: 'beige', steering: 'left', seats: 5, price_per_day: null, currency: null, region: 'nicosia', area: null },
    // Side view only: the front and rear shots of this car show a readable plate (security review, 2026-11-07).
    ['71a3c5e7-9b0d-4f2a-8c46-1e2f3a4b5c05']),
  car('5b7d9f1a-3c6e-4f8b-8da5-a6c8e0f2b306', FIRM_2, 'c2', { make: 'Nissan', model: 'Note Aura', year: 2022, km: 22000, fuel: 'hybrid', gearbox: 'automatic', body_type: 'hatchback', colour: 'white', steering: 'right', seats: 5, price_per_day: 1600, currency: 'TRY', region: 'famagusta', area: null },
    ['8d0f2b4d-6a1c-4e3f-9b63-5a6b7c8d9e11']),
]
export const photoPath = id => `${PHOTO_DIR}/${id}.jpg`
