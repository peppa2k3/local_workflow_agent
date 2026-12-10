const destinations = [
  ["/", "Kịch bản"],
  ["/content", "Quản lý nội dung"],
  ["/remote", "Remote Control"],
  ["/scanner", "Scan YouTube"],
];

export function Navigation({ current }) {
  return (
    <aside className="site-nav">
      <div className="nav-inner">
        <a className="site-brand" href="/">
          <i aria-hidden="true" />
          <span>Workflow Studio<small>Local Agent</small></span>
        </a>
        <nav className="site-links" aria-label="Điều hướng chính">
          <span className="nav-label">WORKSPACE</span>
          {destinations.map(([url, label]) => (
            <a
              key={url}
              href={url}
              aria-current={url === current ? "page" : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="nav-foot">Local Workflow Studio</div>
      </div>
    </aside>
  );
}

export function PageHeader({ title, description, children }) {
  return (
    <header className="page-heading">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children}
    </header>
  );
}

export function Field({ label, children }) {
  return (
    <label className="dashboard-field">
      {label}
      {children}
    </label>
  );
}
