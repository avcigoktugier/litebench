/* templates.js - what "New database" offers: an empty file, or a well-designed schema to start from.
   The first part is data and knows nothing about the screen, so the tests can build every template in Node. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined') { globalThis.Database = require('./database.js'); globalThis.Analysis = require('./analysis.js'); }

const Templates = {
  /**
   * To add a template, add one entry. The dialog and tests/templates.test.js pick it up by themselves.
   * file: name of the new database. about: one sentence for the list. shows: what a student can learn from it.
   * schema: tables, indexes, views, triggers. rows: invented examples, at least one row for every table.
   * Rules: every foreign key says what ON DELETE does and has an index that starts with its column.
   * Dates are text like 2026-03-31. Money is a whole number of cents, because REAL cannot hold 0.10 exactly.
   * No AUTOINCREMENT: it adds a table of SQLite's own, and is only needed when the id of a deleted row must never come back.
   */
  LIST: [
    { id: 'school', name: T('School'), file: 'school.db',
      about: T('Teachers, courses, students and their grades.'),
      shows: T('Students take many courses and courses have many students, so a table of its own, enrolments, connects them.'),
      schema: `
CREATE TABLE teachers (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL,
	email TEXT NOT NULL UNIQUE
);
CREATE TABLE courses (
	id INTEGER PRIMARY KEY,
	code TEXT NOT NULL UNIQUE,
	title TEXT NOT NULL,
	credits INTEGER NOT NULL DEFAULT 5 CHECK (credits BETWEEN 1 AND 15),
	teacher_id INTEGER REFERENCES teachers (id) ON DELETE SET NULL
);
CREATE TABLE students (
	id INTEGER PRIMARY KEY,
	student_no TEXT NOT NULL UNIQUE,
	name TEXT NOT NULL,
	city TEXT,
	born_on TEXT CHECK (born_on IS date(born_on))
);
CREATE TABLE enrolments (
	id INTEGER PRIMARY KEY,
	student_id INTEGER NOT NULL REFERENCES students (id) ON DELETE CASCADE,
	course_id INTEGER NOT NULL REFERENCES courses (id) ON DELETE RESTRICT,
	enrolled_on TEXT NOT NULL DEFAULT CURRENT_DATE,
	UNIQUE (student_id, course_id)
);
CREATE TABLE grades (
	id INTEGER PRIMARY KEY,
	enrolment_id INTEGER NOT NULL REFERENCES enrolments (id) ON DELETE CASCADE,
	exam TEXT NOT NULL CHECK (exam IN ('midterm', 'final')),
	points INTEGER NOT NULL CHECK (points BETWEEN 0 AND 100),
	UNIQUE (enrolment_id, exam)
);
CREATE INDEX courses_by_teacher ON courses (teacher_id);
CREATE INDEX enrolments_by_course ON enrolments (course_id);
CREATE VIEW report_card AS
	SELECT s.student_no, s.name AS student, c.code, c.title AS course,
		max(CASE WHEN g.exam = 'midterm' THEN g.points END) AS midterm,
		max(CASE WHEN g.exam = 'final' THEN g.points END) AS final
	FROM enrolments e JOIN students s ON s.id = e.student_id JOIN courses c ON c.id = e.course_id
		LEFT JOIN grades g ON g.enrolment_id = e.id
	GROUP BY e.id;
CREATE VIEW course_averages AS
	SELECT c.code, c.title, count(DISTINCT e.id) AS students, round(avg(g.points), 1) AS average_points
	FROM courses c LEFT JOIN enrolments e ON e.course_id = c.id LEFT JOIN grades g ON g.enrolment_id = e.id
	GROUP BY c.id;`,
      rows: `
INSERT INTO teachers (id, name, email) VALUES
(1, 'Gülşen Işık', 'gulsen.isik@example.com'),
(2, 'Çağrı Öztürk', 'cagri.ozturk@example.com'),
(3, 'Tuğba Yıldız', 'tugba.yildiz@example.com');
INSERT INTO courses (id, code, title, credits, teacher_id) VALUES
(1, 'BIL101', 'Introduction to Programming', 6, 1),
(2, 'BIL204', 'Databases', 5, 1),
(3, 'MAT101', 'Calculus', 7, 2),
(4, 'TAR110', 'History of Istanbul', 3, 3),
(5, 'IST202', 'Statistics', 5, NULL);
INSERT INTO students (id, student_no, name, city, born_on) VALUES
(1, '2026001', 'Zeynep Çelik', 'İzmir', '2007-04-12'),
(2, '2026002', 'Oğuzhan Şahin', 'Şanlıurfa', '2006-11-30'),
(3, '2026003', 'İrem Güneş', 'İstanbul', '2007-01-08'),
(4, '2026004', 'Barış Koç', 'Eskişehir', '2006-08-23'),
(5, '2026005', 'Büşra Aydın', 'Muğla', '2007-06-17'),
(6, '2026006', 'Umut Ağaoğlu', 'Iğdır', NULL),
(7, '2026007', 'Selin Doğan', 'Kütahya', '2006-12-05'),
(8, '2026008', 'Hüseyin Kılıç', 'Çorum', '2007-03-21');
INSERT INTO enrolments (id, student_id, course_id, enrolled_on) VALUES
(1, 1, 1, '2026-09-14'), (2, 1, 2, '2026-09-14'), (3, 1, 3, '2026-09-15'),
(4, 2, 1, '2026-09-14'), (5, 2, 4, '2026-09-16'),
(6, 3, 2, '2026-09-15'), (7, 3, 3, '2026-09-15'), (8, 3, 5, '2026-09-18'),
(9, 4, 1, '2026-09-16'), (10, 4, 3, '2026-09-16'),
(11, 5, 2, '2026-09-17'), (12, 5, 4, '2026-09-17'),
(13, 6, 1, '2026-09-21'),
(14, 7, 2, '2026-09-18'), (15, 7, 5, '2026-09-18'),
(16, 8, 3, '2026-09-21');
INSERT INTO grades (enrolment_id, exam, points) VALUES
(1, 'midterm', 78), (1, 'final', 85), (2, 'midterm', 92), (2, 'final', 88), (3, 'midterm', 61), (3, 'final', 70),
(4, 'midterm', 45), (4, 'final', 58), (5, 'midterm', 83), (5, 'final', 90), (6, 'midterm', 74), (6, 'final', 79),
(7, 'midterm', 88), (7, 'final', 95), (8, 'midterm', 67), (9, 'midterm', 90), (9, 'final', 94), (10, 'midterm', 52),
(10, 'final', 49), (11, 'midterm', 70), (11, 'final', 66), (12, 'midterm', 100), (12, 'final', 97), (14, 'midterm', 81),
(14, 'final', 76), (15, 'midterm', 59), (16, 'midterm', 73), (16, 'final', 80);` },

    { id: 'shop', name: T('Shop'), file: 'shop.db',
      about: T('Customers, products and orders with several lines.'),
      shows: T('An order line keeps the price of the day, so old orders stay right when a price changes. A trigger writes down every price change.'),
      schema: `
CREATE TABLE customers (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL,
	email TEXT NOT NULL UNIQUE,
	city TEXT,
	created_on TEXT NOT NULL DEFAULT CURRENT_DATE
);
CREATE TABLE products (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL UNIQUE,
	price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
	for_sale INTEGER NOT NULL DEFAULT 1 CHECK (for_sale IN (0, 1))
);
CREATE TABLE orders (
	id INTEGER PRIMARY KEY,
	customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
	ordered_on TEXT NOT NULL DEFAULT CURRENT_DATE,
	status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'paid', 'shipped', 'cancelled'))
);
CREATE TABLE order_lines (
	order_id INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
	product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
	quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
	unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
	PRIMARY KEY (order_id, product_id)
);
CREATE TABLE price_changes (
	id INTEGER PRIMARY KEY,
	product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE CASCADE,
	old_price_cents INTEGER NOT NULL,
	new_price_cents INTEGER NOT NULL,
	changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX orders_by_customer ON orders (customer_id, ordered_on);
CREATE INDEX order_lines_by_product ON order_lines (product_id);
CREATE INDEX price_changes_by_product ON price_changes (product_id);
CREATE VIEW order_totals AS
	SELECT o.id AS order_id, c.name AS customer, o.ordered_on, o.status,
		coalesce(sum(l.quantity * l.unit_price_cents), 0) / 100.0 AS total
	FROM orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN order_lines l ON l.order_id = o.id
	GROUP BY o.id;
CREATE VIEW product_sales AS
	SELECT p.name AS product, coalesce(sum(s.quantity), 0) AS sold, coalesce(sum(s.quantity * s.unit_price_cents), 0) / 100.0 AS revenue
	FROM products p LEFT JOIN (
		SELECT l.* FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status <> 'cancelled'
	) s ON s.product_id = p.id
	GROUP BY p.id;
CREATE TRIGGER log_price_change AFTER UPDATE OF price_cents ON products WHEN OLD.price_cents <> NEW.price_cents
BEGIN
	INSERT INTO price_changes (product_id, old_price_cents, new_price_cents) VALUES (NEW.id, OLD.price_cents, NEW.price_cents);
END;`,
      rows: `
INSERT INTO customers (id, name, email, city, created_on) VALUES
(1, 'Ayşe Karagöz', 'ayse.karagoz@example.com', 'İstanbul', '2026-01-09'),
(2, 'Çınar Yılmaz', 'cinar.yilmaz@example.com', 'Ankara', '2026-01-22'),
(3, 'Gökçe Şimşek', 'gokce.simsek@example.com', 'Muğla', '2026-02-03'),
(4, 'İlker Tütüncü', 'ilker.tutuncu@example.com', 'Diyarbakır', '2026-02-18'),
(5, 'Ömür Bağcı', 'omur.bagci@example.com', 'Çanakkale', '2026-03-02');
INSERT INTO products (id, name, price_cents, for_sale) VALUES
(1, 'Turkish coffee 250 g', 18500, 1),
(2, 'Copper coffee pot', 64000, 1),
(3, 'Black tea 500 g', 15990, 1),
(4, 'Tea glasses, set of 6', 27500, 1),
(5, 'Lokum with pistachio', 32000, 1),
(6, 'Olive oil soap', 7500, 1),
(7, 'Peshtemal towel', 45000, 0);
INSERT INTO orders (id, customer_id, ordered_on, status) VALUES
(1, 1, '2026-01-10', 'shipped'),
(2, 2, '2026-01-24', 'shipped'),
(3, 1, '2026-02-14', 'shipped'),
(4, 3, '2026-02-15', 'cancelled'),
(5, 4, '2026-03-01', 'shipped'),
(6, 3, '2026-03-05', 'paid'),
(7, 2, '2026-03-07', 'paid'),
(8, 1, '2026-03-08', 'new');
INSERT INTO order_lines (order_id, product_id, quantity, unit_price_cents) VALUES
(1, 1, 2, 16500), (1, 2, 1, 64000),
(2, 3, 3, 15990), (2, 4, 1, 27500),
(3, 5, 2, 29500), (3, 1, 1, 16500),
(4, 7, 4, 45000),
(5, 6, 6, 7500), (5, 3, 1, 15990), (5, 5, 1, 32000),
(6, 4, 2, 27500), (6, 3, 2, 15990),
(7, 1, 4, 18500),
(8, 2, 1, 64000), (8, 1, 1, 18500), (8, 6, 3, 7500);
INSERT INTO price_changes (product_id, old_price_cents, new_price_cents, changed_at) VALUES
(5, 29500, 32000, '2026-02-20 09:15:00'),
(1, 16500, 18500, '2026-03-02 08:40:00');` },

    { id: 'blog', name: T('Blog'), file: 'blog.db',
      about: T('Authors and posts, with comments and tags.'),
      shows: T('A comment can answer another comment, so comments refer to their own table. post_tags gives a post any number of tags.'),
      schema: `
CREATE TABLE authors (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL,
	email TEXT NOT NULL UNIQUE
);
CREATE TABLE posts (
	id INTEGER PRIMARY KEY,
	author_id INTEGER NOT NULL REFERENCES authors (id) ON DELETE RESTRICT,
	title TEXT NOT NULL CHECK (trim(title) <> ''),
	slug TEXT NOT NULL UNIQUE,
	body TEXT NOT NULL DEFAULT '',
	published_at TEXT,
	updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE comments (
	id INTEGER PRIMARY KEY,
	post_id INTEGER NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
	answers_id INTEGER REFERENCES comments (id) ON DELETE CASCADE,
	writer TEXT NOT NULL,
	body TEXT NOT NULL CHECK (trim(body) <> ''),
	written_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE tags (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE post_tags (
	post_id INTEGER NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
	tag_id INTEGER NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
	PRIMARY KEY (post_id, tag_id)
);
CREATE INDEX posts_by_author ON posts (author_id);
CREATE INDEX comments_by_post ON comments (post_id, written_at);
CREATE INDEX comments_by_answered ON comments (answers_id);
CREATE INDEX post_tags_by_tag ON post_tags (tag_id);
CREATE VIEW published_posts AS
	SELECT p.id, p.title, a.name AS author, p.published_at,
		(SELECT count(*) FROM comments c WHERE c.post_id = p.id) AS comments,
		(SELECT group_concat(t.name, ', ') FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id) AS tags
	FROM posts p JOIN authors a ON a.id = p.author_id
	WHERE p.published_at IS NOT NULL
	ORDER BY p.published_at DESC;
CREATE VIEW tag_counts AS
	SELECT t.name AS tag, count(pt.post_id) AS posts
	FROM tags t LEFT JOIN post_tags pt ON pt.tag_id = t.id
	GROUP BY t.id;
CREATE TRIGGER posts_updated AFTER UPDATE OF title, body ON posts
BEGIN
	UPDATE posts SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;`,
      rows: `
INSERT INTO authors (id, name, email) VALUES
(1, 'Defne Akçay', 'defne.akcay@example.com'),
(2, 'Yiğit Gündoğdu', 'yigit.gundogdu@example.com'),
(3, 'Şule Özkan', 'sule.ozkan@example.com');
INSERT INTO posts (id, author_id, title, slug, body, published_at, updated_at) VALUES
(1, 1, 'A weekend in Safranbolu', 'weekend-in-safranbolu', 'The old houses look best early in the morning, before the first bus arrives.', '2026-02-06 09:00:00', '2026-02-06 09:00:00'),
(2, 2, 'How I learned SQL', 'how-i-learned-sql', 'I started with one table and one question. The joins came later.', '2026-02-17 18:30:00', '2026-02-19 08:12:00'),
(3, 1, 'Breakfast in Van', 'breakfast-in-van', 'Order less than you think. The table will be full anyway.', '2026-03-03 07:45:00', '2026-03-03 07:45:00'),
(4, 3, 'Three walks along the Bosphorus', 'three-bosphorus-walks', 'From Ortaköy to Bebek, from Kuzguncuk to Çengelköy, and one for rainy days.', '2026-03-14 12:00:00', '2026-03-14 12:00:00'),
(5, 2, 'Indexes without fear', 'indexes-without-fear', 'Still to do: an example with a slow query.', NULL, '2026-03-20 21:05:00');
INSERT INTO comments (id, post_id, answers_id, writer, body, written_at) VALUES
(1, 1, NULL, 'Mert', 'Which month is the best one to go?', '2026-02-06 11:20:00'),
(2, 1, 1, 'Defne Akçay', 'May, before it gets hot.', '2026-02-06 13:02:00'),
(3, 1, 2, 'Mert', 'Thank you, the tickets are booked.', '2026-02-07 08:15:00'),
(4, 2, NULL, 'Ezgi', 'The part about LEFT JOIN helped me a lot.', '2026-02-18 10:44:00'),
(5, 2, NULL, 'Kağan', 'Will there be a second part?', '2026-02-20 16:31:00'),
(6, 2, 5, 'Yiğit Gündoğdu', 'Yes, about indexes.', '2026-02-20 19:00:00'),
(7, 3, NULL, 'İpek', 'Now I am hungry.', '2026-03-03 08:01:00'),
(8, 4, NULL, 'Ezgi', 'The rainy one is my favourite.', '2026-03-15 17:25:00');
INSERT INTO tags (id, name) VALUES (1, 'travel'), (2, 'food'), (3, 'sql'), (4, 'learning'), (5, 'istanbul');
INSERT INTO post_tags (post_id, tag_id) VALUES (1, 1), (2, 3), (2, 4), (3, 1), (3, 2), (4, 1), (4, 5), (5, 3), (5, 4);` },

    { id: 'budget', name: T('Personal budget'), file: 'budget.db',
      about: T('Accounts, categories, and what comes in and goes out.'),
      shows: T('Money is stored as whole cents, never as REAL. Balances are not stored at all: a view adds them up, so they cannot be wrong.'),
      schema: `
CREATE TABLE accounts (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL UNIQUE,
	kind TEXT NOT NULL DEFAULT 'bank' CHECK (kind IN ('bank', 'cash', 'card')),
	opening_cents INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE categories (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL UNIQUE,
	kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('income', 'expense')),
	monthly_limit_cents INTEGER CHECK (monthly_limit_cents > 0)
);
CREATE TABLE transactions (
	id INTEGER PRIMARY KEY,
	account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
	category_id INTEGER NOT NULL REFERENCES categories (id) ON DELETE RESTRICT,
	happened_on TEXT NOT NULL DEFAULT CURRENT_DATE CHECK (happened_on IS date(happened_on)),
	amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
	note TEXT
);
CREATE INDEX transactions_by_account ON transactions (account_id, happened_on);
CREATE INDEX transactions_by_category ON transactions (category_id, happened_on);
CREATE VIEW account_balances AS
	SELECT a.name AS account,
		(a.opening_cents + coalesce(sum(CASE c.kind WHEN 'income' THEN t.amount_cents ELSE -t.amount_cents END), 0)) / 100.0 AS balance
	FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id LEFT JOIN categories c ON c.id = t.category_id
	GROUP BY a.id;
CREATE VIEW monthly_spending AS
	SELECT substr(t.happened_on, 1, 7) AS month, c.name AS category, sum(t.amount_cents) / 100.0 AS spent,
		c.monthly_limit_cents / 100.0 AS monthly_limit, coalesce(sum(t.amount_cents) > c.monthly_limit_cents, 0) AS over_limit
	FROM transactions t JOIN categories c ON c.id = t.category_id
	WHERE c.kind = 'expense'
	GROUP BY month, c.id;`,
      rows: `
INSERT INTO accounts (id, name, kind, opening_cents) VALUES
(1, 'Salary account', 'bank', 1250000),
(2, 'Wallet', 'cash', 80000),
(3, 'Credit card', 'card', 0);
INSERT INTO categories (id, name, kind, monthly_limit_cents) VALUES
(1, 'Salary', 'income', NULL),
(2, 'Private lessons', 'income', NULL),
(3, 'Rent', 'expense', NULL),
(4, 'Groceries', 'expense', 600000),
(5, 'Transport', 'expense', 150000),
(6, 'Eating out', 'expense', 200000),
(7, 'Bills', 'expense', 300000);
INSERT INTO transactions (id, account_id, category_id, happened_on, amount_cents, note) VALUES
(1, 1, 1, '2026-02-01', 4200000, 'February'),
(2, 1, 3, '2026-02-02', 1800000, NULL),
(3, 3, 4, '2026-02-05', 184550, 'Market in Kadıköy'),
(4, 1, 7, '2026-02-10', 94075, 'Electricity'),
(5, 2, 6, '2026-02-12', 42000, 'Lunch with Tuğçe'),
(6, 1, 5, '2026-02-13', 60000, 'İstanbulkart'),
(7, 3, 4, '2026-02-19', 231090, NULL),
(8, 2, 2, '2026-02-21', 150000, 'Mathematics, Doğukan'),
(9, 3, 6, '2026-02-27', 118500, 'Birthday dinner'),
(10, 1, 1, '2026-03-01', 4200000, 'March'),
(11, 1, 3, '2026-03-02', 1800000, NULL),
(12, 3, 4, '2026-03-04', 312075, 'Holiday shopping'),
(13, 1, 7, '2026-03-09', 101040, 'Electricity'),
(14, 1, 7, '2026-03-11', 38990, 'Internet'),
(15, 2, 5, '2026-03-13', 25000, 'Taxi'),
(16, 3, 6, '2026-03-14', 96500, 'Fish restaurant in Sarıyer'),
(17, 3, 6, '2026-03-20', 129000, 'Concert evening'),
(18, 2, 2, '2026-03-21', 150000, 'Mathematics, Doğukan'),
(19, 3, 4, '2026-03-23', 208035, NULL);` },

    { id: 'inventory', name: T('Inventory'), file: 'inventory.db',
      about: T('What an office or a workshop has, where it is, and who supplies it.'),
      shows: T('Every delivery and every use is one movement, and a view adds them up to the stock. A trigger refuses to take out more than there is.'),
      schema: `
CREATE TABLE suppliers (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL UNIQUE,
	phone TEXT,
	city TEXT
);
CREATE TABLE locations (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL UNIQUE
);
CREATE TABLE items (
	id INTEGER PRIMARY KEY,
	code TEXT NOT NULL UNIQUE,
	name TEXT NOT NULL,
	unit TEXT NOT NULL DEFAULT 'piece' CHECK (unit IN ('piece', 'box', 'pack', 'litre')),
	minimum INTEGER NOT NULL DEFAULT 0 CHECK (minimum >= 0),
	supplier_id INTEGER REFERENCES suppliers (id) ON DELETE SET NULL
);
CREATE TABLE movements (
	id INTEGER PRIMARY KEY,
	item_id INTEGER NOT NULL REFERENCES items (id) ON DELETE RESTRICT,
	location_id INTEGER NOT NULL REFERENCES locations (id) ON DELETE RESTRICT,
	quantity INTEGER NOT NULL CHECK (quantity <> 0),
	reason TEXT NOT NULL CHECK (reason IN ('delivery', 'use', 'transfer', 'correction')),
	moved_on TEXT NOT NULL DEFAULT CURRENT_DATE
);
CREATE INDEX items_by_supplier ON items (supplier_id);
CREATE INDEX movements_by_item ON movements (item_id, location_id);
CREATE INDEX movements_by_location ON movements (location_id);
CREATE VIEW stock AS
	SELECT i.code, i.name AS item, l.name AS location, sum(m.quantity) AS quantity, i.unit
	FROM movements m JOIN items i ON i.id = m.item_id JOIN locations l ON l.id = m.location_id
	GROUP BY m.item_id, m.location_id;
CREATE VIEW items_to_order AS
	SELECT i.code, i.name AS item, coalesce(sum(m.quantity), 0) AS quantity, i.minimum, s.name AS supplier, s.phone
	FROM items i LEFT JOIN movements m ON m.item_id = i.id LEFT JOIN suppliers s ON s.id = i.supplier_id
	GROUP BY i.id
	HAVING coalesce(sum(m.quantity), 0) < i.minimum;
CREATE TRIGGER refuse_missing_stock BEFORE INSERT ON movements
WHEN NEW.quantity < 0 AND NEW.quantity + (SELECT coalesce(sum(quantity), 0) FROM movements WHERE item_id = NEW.item_id AND location_id = NEW.location_id) < 0
BEGIN
	SELECT RAISE(ABORT, 'There is not enough of this item at this location.');
END;`,
      rows: `
INSERT INTO suppliers (id, name, phone, city) VALUES
(1, 'Çınaraltı Kırtasiye', '0555 000 0001', 'Bursa'),
(2, 'Işıklar Elektrik', '0555 000 0002', 'İzmir'),
(3, 'Yeşilırmak Temizlik', NULL, 'Amasya');
INSERT INTO locations (id, name) VALUES (1, 'Storeroom'), (2, 'Front office'), (3, 'Meeting room');
INSERT INTO items (id, code, name, unit, minimum, supplier_id) VALUES
(1, 'PAP-A4', 'Paper A4, 500 sheets', 'pack', 10, 1),
(2, 'PEN-BLU', 'Ballpoint pen, blue', 'box', 3, 1),
(3, 'BUL-E27', 'Light bulb E27', 'piece', 8, 2),
(4, 'CAB-HDMI', 'HDMI cable 2 m', 'piece', 2, 2),
(5, 'CLN-GLS', 'Glass cleaner', 'litre', 4, 3),
(6, 'CHR-FLD', 'Folding chair', 'piece', 0, NULL);
INSERT INTO movements (id, item_id, location_id, quantity, reason, moved_on) VALUES
(1, 1, 1, 20, 'delivery', '2026-01-12'),
(2, 2, 1, 6, 'delivery', '2026-01-12'),
(3, 3, 1, 12, 'delivery', '2026-01-15'),
(4, 4, 1, 4, 'delivery', '2026-01-15'),
(5, 5, 1, 5, 'delivery', '2026-01-19'),
(6, 6, 3, 14, 'delivery', '2026-01-20'),
(7, 1, 1, -5, 'transfer', '2026-01-22'),
(8, 1, 2, 5, 'transfer', '2026-01-22'),
(9, 1, 2, -4, 'use', '2026-02-06'),
(10, 2, 1, -2, 'use', '2026-02-09'),
(11, 3, 1, -5, 'use', '2026-02-11'),
(12, 4, 1, -1, 'transfer', '2026-02-16'),
(13, 4, 3, 1, 'transfer', '2026-02-16'),
(14, 5, 1, -2, 'use', '2026-02-24'),
(15, 6, 3, -1, 'correction', '2026-03-02'),
(16, 1, 1, -3, 'use', '2026-03-05');` },

    { id: 'club', name: T('Club'), file: 'club.db',
      about: T('Members, events with a limited number of places, and yearly fees.'),
      shows: T('One member registers once for an event, and pays one fee a year: the keys see to that. A trigger refuses a registration when the event is full.'),
      schema: `
CREATE TABLE members (
	id INTEGER PRIMARY KEY,
	name TEXT NOT NULL,
	email TEXT NOT NULL UNIQUE,
	phone TEXT,
	joined_on TEXT NOT NULL DEFAULT CURRENT_DATE,
	active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
CREATE TABLE events (
	id INTEGER PRIMARY KEY,
	title TEXT NOT NULL,
	place TEXT,
	starts_at TEXT NOT NULL,
	places INTEGER NOT NULL DEFAULT 20 CHECK (places > 0)
);
CREATE TABLE registrations (
	event_id INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE,
	member_id INTEGER NOT NULL REFERENCES members (id) ON DELETE CASCADE,
	registered_on TEXT NOT NULL DEFAULT CURRENT_DATE,
	attended INTEGER NOT NULL DEFAULT 0 CHECK (attended IN (0, 1)),
	PRIMARY KEY (event_id, member_id)
);
CREATE TABLE fees (
	id INTEGER PRIMARY KEY,
	member_id INTEGER NOT NULL REFERENCES members (id) ON DELETE RESTRICT,
	year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
	amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
	paid_on TEXT,
	UNIQUE (member_id, year)
);
CREATE INDEX registrations_by_member ON registrations (member_id);
CREATE VIEW free_places AS
	SELECT e.title, e.starts_at, e.places, e.places - count(r.member_id) AS free
	FROM events e LEFT JOIN registrations r ON r.event_id = e.id
	GROUP BY e.id;
CREATE VIEW unpaid_fees AS
	SELECT m.name, m.email, f.year, f.amount_cents / 100.0 AS amount
	FROM fees f JOIN members m ON m.id = f.member_id
	WHERE f.paid_on IS NULL;
CREATE TRIGGER refuse_full_event BEFORE INSERT ON registrations
WHEN (SELECT count(*) FROM registrations WHERE event_id = NEW.event_id) >= (SELECT places FROM events WHERE id = NEW.event_id)
BEGIN
	SELECT RAISE(ABORT, 'This event is full.');
END;`,
      rows: `
INSERT INTO members (id, name, email, phone, joined_on, active) VALUES
(1, 'Nilüfer Taş', 'nilufer.tas@example.com', '0555 000 0011', '2023-10-02', 1),
(2, 'Görkem Aksoy', 'gorkem.aksoy@example.com', '0555 000 0012', '2024-02-15', 1),
(3, 'Işıl Demirtaş', 'isil.demirtas@example.com', NULL, '2024-09-30', 1),
(4, 'Tolga Üstün', 'tolga.ustun@example.com', '0555 000 0014', '2025-01-20', 1),
(5, 'Cansu Eroğlu', 'cansu.eroglu@example.com', NULL, '2025-03-11', 0),
(6, 'Halil İnce', 'halil.ince@example.com', '0555 000 0016', '2025-11-08', 1);
INSERT INTO events (id, title, place, starts_at, places) VALUES
(1, 'Hike on Uludağ', 'Bursa', '2026-02-21 08:00', 12),
(2, 'Photo workshop', 'Club room, Beşiktaş', '2026-03-14 14:00', 4),
(3, 'Spring picnic', 'Belgrad Ormanı', '2026-04-25 11:00', 30);
INSERT INTO registrations (event_id, member_id, registered_on, attended) VALUES
(1, 1, '2026-02-01', 1), (1, 2, '2026-02-03', 1), (1, 4, '2026-02-10', 0),
(2, 1, '2026-02-25', 1), (2, 3, '2026-02-26', 1), (2, 4, '2026-03-01', 1), (2, 6, '2026-03-02', 1),
(3, 2, '2026-03-20', 0), (3, 3, '2026-03-21', 0), (3, 6, '2026-03-28', 0);
INSERT INTO fees (id, member_id, year, amount_cents, paid_on) VALUES
(1, 1, 2025, 60000, '2025-01-14'), (2, 2, 2025, 60000, '2025-01-30'), (3, 3, 2025, 60000, '2025-02-08'),
(4, 4, 2025, 60000, '2025-02-01'), (5, 5, 2025, 60000, NULL),
(6, 1, 2026, 75000, '2026-01-09'), (7, 2, 2026, 75000, NULL), (8, 3, 2026, 75000, '2026-02-02'),
(9, 4, 2026, 75000, NULL), (10, 6, 2026, 75000, '2026-01-27');` }
  ],

  /** A new database made from a template. Nothing in it is the user's work yet, so it does not count as unsaved. */
  make(SQL, t, rows = true) {
    const db = new Database(SQL, null, t.file);
    try { db.importSql(t.schema + (rows ? t.rows : '')); } catch (e) { db.close(); throw e; }
    db.commit();
    db.unsaved = false; db.log.length = 0;
    return db;
  },

  /** Tables and foreign keys, read from the schema itself, so that the dialog never says something else than the database. */
  outline(SQL, t) {
    if (this.outlines.has(t)) return this.outlines.get(t);
    const db = this.make(SQL, t, false);
    try {
      const made = db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY rowid", [], { log: false }).rows.flat();
      const tables = Analysis.model(db).sort((a, b) => made.indexOf(a.name) - made.indexOf(b.name)), result = {
        tables: tables.map(x => x.name),
        links: tables.flatMap(x => x.links.map(l => ({ table: x.name, column: l.from, to: l.table, onDelete: l.onDelete })).reverse())   // SQLite lists the last one first
      };
      this.outlines.set(t, result);
      return result;
    } finally { db.close(); }
  },
  outlines: new Map(),

  // ---------------------------------------------------------------- the dialog

  /** What a foreign key does when the row it points to is deleted, in words. */
  rule: l => ({ CASCADE: T`deleted together with the row in ${l.to}`, 'SET NULL': T`left empty when the row in ${l.to} is deleted`, RESTRICT: T`a row in ${l.to} cannot be deleted while it is used` })[l.onDelete] || '',

  /** Asks what the new database starts with. The empty one is chosen at first, so Enter or one click is enough for it. */
  async dialog() {
    let chosen = null;
    const rows = check(T('Add example rows'), true, { id: 'exampleRows' });
    const detail = el('div', { class: 'template-detail', id: 'templateDetail' });
    const choose = (t, card) => {
      chosen = t;
      if (!t) { detail.remove(); return; }
      const { tables, links } = this.outline(App.SQL, t);
      detail.replaceChildren(el('p', {}, t.shows), el('p', {}, el('b', {}, T('Tables: ')), tables.join(', ')),
        el('div', {}, el('b', {}, T('Relations')), el('ul', {}, links.map(l => el('li', {}, el('code', {}, `${l.table} → ${l.to}`), ' ', el('small', {}, this.rule(l)))))), rows.node);
      card.append(detail);
      list.querySelectorAll('[type=radio]').forEach(r => r.setAttribute('aria-describedby', `${r.id}-about${r.checked ? ' templateDetail' : ''}`));   // read aloud too
      card.scrollIntoView({ block: 'nearest' });
    };
    const option = (t, name, about) => {
      const id = 'template-' + (t?.id || 'empty');
      const card = el('div', { class: 'template' }, el('label', {},
        el('input', { type: 'radio', name: 'template', id, checked: !t, 'aria-labelledby': id + '-name', 'aria-describedby': id + '-about', onchange: () => attempt(() => choose(t, card)) }),
        el('span', {}, el('b', { id: id + '-name' }, name), el('small', { id: id + '-about' }, about))));
      return card;
    };
    const list = el('fieldset', { class: 'templates' }, el('legend', {}, T('Start with')),
      option(null, T('Empty database'), T('No tables yet. You create them yourself.')), this.LIST.map(t => option(t, t.name, t.about)));
    if (!await dialog(T('New database'), list, { ok: T('Create') })) return;
    const t = chosen;
    if (!await App.replace(() => t ? this.make(App.SQL, t, rows.input.checked) : new Database(App.SQL))) return;
    App.show(t ? Diagram : Structure);                // a template is best understood from its picture
    if (t) toast(T`${t.file} is ready. Database, Save As keeps it as a file.`);
  }
};
if (typeof module !== 'undefined') module.exports = Templates;
