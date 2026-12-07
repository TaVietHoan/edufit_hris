<div align="center">

# 🏢 PeopleCore HRIS — Multi-Location Enterprise

**Hệ thống Quản trị Nhân sự Tập trung Đa Cơ sở (Multi-Location HRIS)**  
*Kiến trúc tách lớp hiện đại: Static Frontend (GitHub Pages / Vercel) ↔ Google Apps Script API ↔ Google Sheets & Google Drive*

![Version](https://img.shields.io/badge/Version-2.0.0-2D5A43?style=for-the-badge)
![Frontend](https://img.shields.io/badge/Frontend-HTML5%20%2F%20Vanilla%20JS-1E2421?style=for-the-badge)
![Backend](https://img.shields.io/badge/Backend-Google%20Apps%20Script-4285F4?style=for-the-badge&logo=google&logoColor=white)
![Database](https://img.shields.io/badge/Database-Google%20Sheets%20(28%20Tables)-34A853?style=for-the-badge&logo=googlesheets&logoColor=white)
![Storage](https://img.shields.io/badge/Storage-Google%20Drive-FBBC04?style=for-the-badge&logo=googledrive&logoColor=black)

</div>

---

## 📌 Tổng quan hệ thống

**PeopleCore HRIS** là hệ thống quản trị thông tin nhân sự toàn diện dành cho doanh nghiệp có nhiều **Pháp nhân (Công ty)** và **Cơ sở / Chi nhánh (Locations)**. Hệ thống quản lý trọn vẹn vòng đời nhân sự từ lúc tiếp nhận (Onboarding), hồ sơ 360°, hợp đồng lao động, biến động nhân sự, nghỉ chế độ/thai sản, dữ liệu nền C&B, quan hệ lao động cho đến Offboarding và hệ thống 39 báo cáo quản trị.

> **Lưu ý phạm vi nghiệp vụ:** Hệ thống tập trung vào quản trị hồ sơ, biến động, hợp đồng, chế độ và phân tích nhân sự — **không bao gồm** phân hệ chấm công (Check-in/Check-out) và tăng ca (Overtime).

---

## ✨ Tính năng nổi bật

### ⚡ 1. Kiến trúc Zero-Lag & Đồng bộ ngầm (Optimistic UI)
- **Tải dữ liệu 1 lần (`GET_INITIAL_BUNDLE`)**: Ngay sau khi đăng nhập, toàn bộ dữ liệu thuộc phạm vi cơ sở được tải một lần về bộ nhớ đệm trình duyệt (`APP_STORE`). Chuyển tab, tìm kiếm, lọc, xem hồ sơ 360° và chạy 39 báo cáo diễn ra tức thì (**0ms độ trễ mạng**).
- **Lưu ngầm tuần tự (`BG_SYNC`)**: Mọi thao tác thêm/sửa/duyệt/xóa mềm cập nhật giao diện ngay lập tức, sau đó đẩy vào hàng đợi đồng bộ ngầm về Google Sheets kèm chỉ báo trạng thái trên thanh công cụ.
- **Chunked Cache & Execution Cache**: Backend `code.gs` sử dụng cơ chế cache phân mảnh (`CacheService`) và cache theo phiên thực thi để tối ưu tốc độ truy xuất Google Sheets.

### 👤 2. Tiếp nhận Nhân sự Đầy đủ (Full 5-Tab Form) & Quy tắc Mã `1YYMMNNN`
- Nhập trọn vẹn thông tin nhân viên mới trong một màn hình 5 tab:
  1. **Cơ bản & Ảnh đại diện (Avatar)** (tự động nén ảnh trước khi tải lên).
  2. **Công việc & Tổ chức** (Pháp nhân, Cơ sở, Bộ phận, Chức danh, Ngày nhận việc, Thử việc).
  3. **Cá nhân & Gia đình** (CCCD, Địa chỉ, Liên hệ khẩn cấp & Danh sách người phụ thuộc động).
  4. **Học vấn & Chứng chỉ** (Danh sách bằng cấp, chứng chỉ động).
  5. **Lương & Phúc lợi C&B** (Lương cơ bản, Phụ cấp, Lương đóng BHXH/BHYT/BHTN, MST, Ngân hàng).
- **Quy tắc sinh Mã nhân sự tự động (`1 + YY + MM + NNN`)**:
  - Ví dụ: Nhân viên nhận việc tháng 11/2026 sẽ có mã `12611001`.
  - Hệ thống tự động quét toàn bộ mã nhân sự đã tồn tại (kể cả dữ liệu cũ đã import) theo từng tháng để đếm tiếp chính xác (VD: tháng 12/2026 đã có đến `12612030` → người tiếp theo tự động là `12612031`).

### 🗂️ 3. Lưu trữ Google Drive Phân tầng Tự động
Khi tải lên ảnh đại diện hoặc tài liệu đính kèm của nhân viên, hệ thống tự động tạo và lưu đúng cấu trúc thư mục trên Google Drive:

```text
HR_MASTER_ATTACHMENTS/
└── [Tên Pháp nhân / Công ty]/
    └── [Tên Cơ sở]/
        └── [Tên Bộ phận / Phòng ban]/
            └── [Mã nhân viên]_[Họ và tên]/
                ├── AVATAR_12612031_20261207_101500.jpg
                └── ...
```

### 📊 4. Import Excel 1-Sheet Đa bảng (ExcelJS Template)
- Tích hợp trình xuất **file mẫu Excel (`.xlsx`)** chuyên nghiệp ngay trên giao diện:
  - Phân nhóm màu rõ ràng theo 5 khối thông tin.
  - Có **dòng ghi chú hướng dẫn** trực quan và **Cell Note** trên từng tiêu đề cột (định dạng `yyyy-mm-dd`, dropdown chọn nhanh, quy tắc để trống tự sinh mã...).
  - Kèm sheet **`DANH_MUC_THAM_KHAO`** liệt kê sẵn Mã Công ty, Mã Cơ sở, Tên Phòng ban để copy nhanh.
- Chỉ cần điền **1 bảng Excel duy nhất**, khi Import hệ thống tự động kiểm tra lỗi từng dòng (`IMPORT_PREVIEW`) và ghi đồng bộ vào cả 6 bảng: `EMPLOYEE_MASTER`, `PERSONAL_FAMILY`, `FAMILY_MEMBERS`, `EDUCATION`, `PAYROLL_MASTER` và `EMPLOYMENT_HISTORY`.

### 📈 5. Dashboard 3 Cột & 39 Báo cáo Quản trị Chuẩn hóa
- **Dashboard điều hành**: Tái hiện quân số lịch sử tại mọi thời điểm (`reconstructWorkforceAtDate`), biểu đồ Headcount Trend (6M / 12M / Năm nay), Tuyển mới vs Nghỉ việc, Turnover Rate, Retention Rate, HR Insights cảnh báo hợp đồng sắp hết hạn, hết thử việc, thai sản sắp quay lại...
- **39 Báo cáo chia 5 nhóm**:
  - **A. Headcount (01–10)**: Tổng quan, theo công ty, cơ sở, phòng ban, chức danh, giới tính, độ tuổi, thâm niên, trạng thái, biến động Headcount.
  - **B. Recruitment & Movement (11–18)**: Tăng mới, nghỉ việc, điều chuyển, chính thức, hết thử việc, biến động lương, Onboarding, điều chuyển liên cơ sở.
  - **C. Retention & Turnover (19–26)**: Turnover Rate, Retention Rate, phân tích theo cơ sở/phòng ban/thâm niên/thử việc, lý do & xu hướng nghỉ việc.
  - **D. Contract & Compliance (27–34)**: Hợp đồng sắp/đã hết hạn, sắp hết thử việc, hồ sơ thiếu, Onboarding tồn đọng, thai sản, công việc quá hạn.
  - **E. C&B and Payroll (35–39)**: Lưu ý tính lương, lưu ý chưa xử lý, điều chỉnh lương, phụ cấp, các khoản cộng/trừ. *(Yêu cầu quyền `PAYROLL`)*

### 🔐 6. Bảo mật Đa cơ sở & Audit Log
- Tách biệt tài khoản **ADMIN** (Super Admin / System Admin) và **LOCATION** (gắn chặt với cơ sở được cấp quyền).
- Kiểm tra phiên đăng nhập (`USER_SESSIONS`), tự động hết hạn khi không hoạt động, khóa tạm thời khi nhập sai mật khẩu quá số lần quy định.
- **Audit Log**: Ghi nhận toàn bộ thao tác tạo/sửa/xóa/phê duyệt/xuất dữ liệu/xem mật khẩu với cơ chế hoàn tác nguyên tử (Atomic Rollback) nếu ghi log thất bại.

---

## 🏗️ Kiến trúc & Cấu trúc Dự án

```text
peoplecore-hris/
├── index.html      # Giao diện SPA (HTML5 + CSS Design System + CDN ExcelJS/Chart.js/XLSX/Lucide)
├── app.js          # Logic Frontend, API Bridge (CORS-free fetch), APP_STORE, BG_SYNC, 39 Reports
├── code.gs         # Backend Google Apps Script (Deploy dưới dạng Web App kết nối Google Sheets & Drive)
└── README.md       # Tài liệu hướng dẫn triển khai & sử dụng
```

### Cơ sở dữ liệu (28 Sheets trong `HR_MASTER_DATABASE`)
Hệ thống tự động khởi tạo và định dạng toàn bộ 28 bảng tiếng Việt khi chạy lần đầu:
- **Hồ sơ nhân sự**: `EMPLOYEE_MASTER`, `PERSONAL_FAMILY`, `FAMILY_MEMBERS`, `EDUCATION`, `EMPLOYMENT_HISTORY`
- **Vận hành HR**: `MONTHLY_MOVEMENT`, `ONBOARDING`, `LABOR_CONTRACT`, `LEAVE_BENEFITS`, `DOCUMENT_CHECKLIST`, `OFFBOARDING`, `TASK_TRACKER`
- **C&B & Quan hệ LĐ**: `PAYROLL_MASTER`, `SALARY_HISTORY`, `MONTHLY_PAYROLL_NOTES`, `EMPLOYEE_RELATIONS`
- **Danh mục & Hệ thống**: `COMPANIES`, `LOCATIONS`, `DEPARTMENTS`, `POSITIONS`, `MASTER_LIST`, `USERS`, `USER_LOCATION_ACCESS`, `ROLE_PERMISSIONS`, `AUDIT_LOG`, `SYSTEM_CONFIG`, `NOTIFICATIONS`, `USER_SESSIONS`

---

## 🚀 Hướng dẫn Triển khai (Deploy)

### Bước 1: Thiết lập Backend trên Google Apps Script (`code.gs`)
1. Truy cập [script.google.com](https://script.google.com) và tạo một **New Project**.
2. Xóa code mặc định trong file `Code.gs`, dán toàn bộ nội dung file `code.gs` vào và lưu lại (`Ctrl + S`).
3. Chọn hàm **`initializeDatabase`** trên thanh công cụ và nhấn **Run** (cấp quyền Google Sheets & Google Drive khi được hỏi).
   - Hệ thống sẽ tự tạo file Google Sheets tên **`HR_MASTER_DATABASE`** và thư mục Drive **`HR_MASTER_ATTACHMENTS`**.
4. Nhấn **Deploy → New deployment**:
   - **Select type**: `Web app`
   - **Execute as**: `Me` *(tài khoản chủ sở hữu database)*
   - **Who has access**: `Anyone`
5. Nhấn **Deploy** và copy đường dẫn **Web app URL** (có dạng `https://script.google.com/macros/s/.../exec`).

> **Lưu ý khi cập nhật code `code.gs` sau này:** Chọn **Deploy → Manage deployments → Edit (biểu tượng bút chì) → Version: New version → Deploy** để giữ nguyên URL cũ.

### Bước 2: Cấu hình kết nối trong `app.js`
Mở file `app.js`, dán URL Web App vừa copy vào dòng đầu tiên:

```javascript
const GAS_WEB_APP_URL = 'https://script.google.com/macros/s/AKfycb.../exec';
```

*(Nếu bạn để trống biến này, màn hình đăng nhập lần đầu sẽ cho phép nhập trực tiếp URL Web App và lưu vào `localStorage` của trình duyệt).*

### Bước 3: Deploy Frontend lên GitHub Pages hoặc Vercel
1. Tạo repository trên GitHub và push 3 file: `index.html`, `app.js`, `README.md`.
2. **Nếu dùng GitHub Pages**:
   - Vào **Settings → Pages → Build and deployment → Source: Deploy from a branch** → chọn nhánh `main` và thư mục `/ (root)` → **Save**.
3. **Nếu dùng Vercel**:
   - Truy cập [vercel.com](https://vercel.com) → **Add New Project** → Import repository từ GitHub → **Framework Preset: Other** → nhấn **Deploy**.

### Bước 4: Khởi tạo tài khoản Super Admin đầu tiên
1. Mở trang web vừa deploy.
2. Do bảng `USERS` đang trống, hệ thống tự động hiển thị màn hình **Thiết lập hệ thống lần đầu — Tạo tài khoản Super Admin**.
3. Nhập tên hiển thị, tên đăng nhập và mật khẩu (tối thiểu 8 ký tự) để hoàn tất khởi tạo, sau đó đăng nhập và thiết lập Công ty / Cơ sở / Phòng ban / Tài khoản cho từng cơ sở.

---

## 🛠️ Công nghệ sử dụng

- **Frontend**: HTML5, CSS3 (Custom Design System), Vanilla JavaScript (ES6+), [Chart.js](https://www.chartjs.org/), [Lucide Icons](https://lucide.dev/), [SheetJS (xlsx)](https://sheetjs.com/), [ExcelJS](https://github.com/exceljs/exceljs).
- **Backend & Database**: Google Apps Script (V8 Runtime), Google Sheets API (`SpreadsheetApp`), Google Drive API (`DriveApp`), `CacheService`, `LockService`.
- **Hosting**: GitHub Pages / Vercel (Static Hosting).

---

<div align="center">
  <sub>Built for Multi-Location Enterprise HR Operations · Powered by Google Sheets & Vercel / GitHub Pages</sub>
</div>
