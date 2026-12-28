export function RunScenarioForm() {
  return (
    <div className="panel" id="dispatch">
      <div className="section-heading">
        <h2>Giao việc</h2>
        <div className="links">
          <a href="/library">Chọn video</a>
          <a href="/scenarios-pool">Chọn kịch bản kho</a>
          <button id="reset-draft" type="button">Đặt lại</button>
        </div>
      </div>
      <form id="run-form">
        <div className="two">
          <label>
            Chrome profile<select id="run-profile" required></select>
          </label>
          <label>
            Kịch bản<select id="run-scenario" required></select>
          </label>
        </div>
        <div className="source-row" id="source-row" hidden>
          <span id="source-video" role="status"></span>
          <button type="button" id="remove-source">Bỏ video đã chọn</button>
        </div>
        <div id="variables"></div>
        <p id="dispatch-warning" role="status"></p>
        <div className="schedule-controls">
          <button id="run" className="primary" type="submit">
            Chạy trên thiết bị
          </button>
          <label>
            Ngày và giờ chạy
            <input id="schedule-at" type="datetime-local" step="60" />
          </label>
          <button id="schedule-now" type="button">
            Bây giờ
          </button>
          <button id="schedule-later" type="button">
            Sau 15 phút
          </button>
          <button id="schedule-create" type="submit">
            Đặt lịch
          </button>
        </div>
      </form>
    </div>
  );
}
