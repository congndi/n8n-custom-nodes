'use strict';
// Node "Facebook - Tham Gia Nhóm Theo Từ Khóa": tìm nhóm bằng ô tìm kiếm của Facebook (facebook.com/search/groups/?q=<từ khóa>) rồi tham gia.
// Dùng lại TOÀN BỘ phần chạy của node "Tham Gia Nhóm Theo Gợi Ý" (lọc, tham gia an toàn, xoay vòng tài khoản/Page, hạn mức ngày, Telegram,
// nhật ký cho báo cáo); chỉ khác NGUỒN danh sách nhóm. Danh sách tham số được dựng từ node đó, nên hai node luôn có cùng các cài đặt an toàn.
const { FacebookGroupDiscover, runDiscover, PERSONAL_OP, PAGE_OP } = require('./FacebookGroupDiscover.node.js');

const clone = (x) => JSON.parse(JSON.stringify(x));
const OPS = [PERSONAL_OP, PAGE_OP];
const base = new FacebookGroupDiscover().description;

// Tham số của node gợi ý chỉ giữ phần dùng được cho hai thao tác tham gia; điều kiện hiển thị thu lại còn hai thao tác này
function buildProperties() {
	const out = [];
	for (const p0 of base.properties) {
		const p = clone(p0);
		const ds = p.displayOptions && p.displayOptions.show;
		if (ds && ds.operation) {
			const keep = ds.operation.filter((o) => OPS.includes(o));
			if (!keep.length) continue; // tham số chỉ của thao tác cũ (Group ID...): bỏ
			ds.operation = keep;
		}
		const hs = p.displayOptions && p.displayOptions.hide;
		if (hs && hs.operation) hs.operation = hs.operation.filter((o) => OPS.includes(o));
		if (p.name === 'operation') {
			p.options = [
				{ name: 'Tham Gia Nhóm Theo Từ Khóa: Quyền Tài Khoản Cá Nhân', value: PERSONAL_OP, description: 'Tìm nhóm theo từ khóa bằng tài khoản cá nhân (một hoặc tất cả tài khoản, xoay vòng) rồi tham gia bằng chính tài khoản đó', action: 'Tìm nhóm theo từ khóa và tham gia bằng tài khoản cá nhân' },
				{ name: 'Tham Gia Nhóm Theo Từ Khóa: Quyền Page', value: PAGE_OP, description: 'Tìm nhóm theo từ khóa bằng quyền Page rồi tham gia bằng Page. Nguồn Page = "Tất Cả Page" thì tự xoay vòng các Page của mọi tài khoản', action: 'Tìm nhóm theo từ khóa và tham gia bằng Page' },
			];
			p.default = PERSONAL_OP;
		}
		if (p.name === 'pageActorId') p.description = 'Page sẽ tìm nhóm và tham gia. Page chỉ có quyền Meta Business Suite được ghi nhãn " - Meta Business Suite" (không dùng được)';
		if (p.name === 'maxScan') { p.displayName = 'Số Nhóm Tối Đa Đọc Từ Kết Quả Tìm Kiếm'; p.description = 'Đọc tối đa bấy nhiêu nhóm từ kết quả tìm kiếm (theo thứ tự Facebook xếp, nhóm liên quan nhất trước). Nhóm đã gửi yêu cầu trước đó được tự bỏ qua nên không cần đặt quá lớn'; }
		if (p.name === 'keywords') { p.displayName = 'Lọc Thêm: Tên Nhóm Phải Chứa'; p.description = 'Không bắt buộc. Để trống = lấy mọi nhóm tìm được. Điền để chỉ giữ nhóm có TÊN chứa từ này (mỗi dòng một từ, không phân biệt hoa/thường và dấu tiếng Việt), ví dụ để loại bớt nhóm nước ngoài hay nhóm lạc đề.'; }
		out.push(p);
	}
	const search = [
		{
			displayName: 'Từ Khóa Tìm Kiếm',
			name: 'searchKeywords',
			type: 'string',
			typeOptions: { rows: 4 },
			default: 'golf',
			required: true,
			placeholder: 'golf\nhội golf\nmua bán gậy golf',
			description: 'Mỗi dòng MỘT từ khóa, giống như gõ vào ô tìm kiếm nhóm của Facebook (facebook.com/search/groups/?q=...). Đổi từ khóa ở đây là đổi danh sách nhóm tìm được. Mỗi lượt chạy dùng lần lượt từ khóa kế tiếp trong danh sách (xoay vòng), nên nhiều từ khóa khác nhau sẽ cho nhiều nhóm mới hơn; chạy thử không làm xoay vòng',
		},
		{
			displayName: 'Số Từ Khóa Mỗi Lượt',
			name: 'keywordsPerRun',
			type: 'number',
			typeOptions: { minValue: 1, maxValue: 5 },
			default: 1,
			description: 'Mỗi lượt chạy quét bao nhiêu từ khóa (lấy lần lượt trong danh sách, quay vòng). Mặc định 1; tăng nếu muốn mỗi lượt có nhiều nhóm ứng viên hơn',
		},
	];
	const advanced = [
		{
			displayName: 'Nâng Cao: Doc ID Truy Vấn Tìm Kiếm',
			name: 'searchDocId',
			type: 'string',
			default: '',
			description: 'KHÔNG cần điền khi chế độ tự động đã ra nhóm. Chỉ dùng khi chế độ tự động báo 0 nhóm, hoặc khi muốn lật thêm nhiều trang kết quả. Cách lấy: mở facebook.com/search/groups/?q=golf, bấm F12 > tab Network, ô lọc gõ graphql, cuộn trang cho tải thêm nhóm, bấm vào yêu cầu có fb_api_req_friendly_name là SearchCometResultsPaginatedResultsQuery (hoặc SearchCometResultsInitialResultsQuery), mở Payload và chép giá trị doc_id vào đây',
		},
		{
			displayName: 'Nâng Cao: Tên Truy Vấn',
			name: 'searchFriendlyName',
			type: 'string',
			default: '',
			description: 'Giá trị fb_api_req_friendly_name của yêu cầu đã bắt (ví dụ SearchCometResultsPaginatedResultsQuery). Để trống = dùng SearchCometResultsPaginatedResultsQuery',
		},
		{
			displayName: 'Nâng Cao: Variables Mẫu',
			name: 'searchVariables',
			type: 'string',
			typeOptions: { rows: 6 },
			default: '',
			description: 'Chép nguyên giá trị "variables" của yêu cầu đã bắt (một chuỗi JSON), rồi sửa 2 chỗ: thay từ khóa bạn đã tìm bằng {{keyword}} và giá trị cursor bằng {{cursor}} (chỗ nào là null ở yêu cầu đầu thì cũng thay bằng {{cursor}}). Có thể dùng {{uuid}} cho các mã ngẫu nhiên (ví dụ bsid). Chỉ có tác dụng khi đã điền Doc ID',
		},
	];
	const iOp = out.findIndex((p) => p.name === 'operation');
	out.splice(iOp + 1, 0, ...search);
	const iDebug = out.findIndex((p) => p.name === 'debug');
	out.splice(iDebug >= 0 ? iDebug : out.length, 0, ...advanced);
	return out;
}

class FacebookGroupSearch {
	constructor() {
		this.description = {
			displayName: 'Facebook - Tham Gia Nhóm Theo Từ Khóa',
			name: 'facebookGroupSearchJoin',
			icon: 'file:facebook.svg',
			group: ['transform'],
			version: 1,
			description: 'Tìm nhóm Facebook theo từ khóa (như gõ vào ô tìm kiếm nhóm: facebook.com/search/groups/?q=golf) rồi tham gia, bằng quyền tài khoản cá nhân hoặc quyền Page. Dùng khi nhóm gợi ý không có nhóm đúng chủ đề. Xoay vòng nhiều từ khóa, nhiều tài khoản/Page; có chạy thử, giới hạn theo ngày, tự gửi Telegram',
			defaults: { name: 'Facebook - Tham Gia Nhóm Theo Từ Khóa' },
			inputs: ['main'],
			outputs: ['main'],
			credentials: clone(base.credentials),
			properties: buildProperties(),
		};
		this.methods = new FacebookGroupDiscover().methods;
	}

	async execute() {
		return runDiscover.call(this, { source: 'search' });
	}
}

module.exports = { FacebookGroupSearch };
