import { BarChart3, CalendarDays, IndianRupee, MapPin, Users } from "lucide-react";

/**
 * The five modules under the hero. Each line describes what the product
 * does today — no selfie check-in, no continuous tracking, and no promise
 * of statutory compliance (FlowHRMS prepares payroll inputs; Terms §4).
 */
const FEATURES = [
  { title: "Attendance Management", body: "GPS check-in & check-out, who's in at a glance", Icon: MapPin, tone: "violet" },
  { title: "Leave Management", body: "Leave policies & quick approvals", Icon: CalendarDays, tone: "blue" },
  { title: "Payroll Processing", body: "Salary inputs, adjustments & payslips", Icon: IndianRupee, tone: "green" },
  { title: "Employee Self-Service", body: "Empower your team on mobile", Icon: Users, tone: "rose" },
  { title: "Reports & Analytics", body: "Insights for better decisions", Icon: BarChart3, tone: "amber" },
] as const;

export function FeatureCards() {
  return (
    <ul className="m-features">
      {FEATURES.map(({ title, body, Icon, tone }) => (
        <li key={title} className="m-feature">
          <span className="m-feature-icon" data-tone={tone} aria-hidden="true">
            <Icon strokeWidth={2} />
          </span>
          <span>
            <span className="m-feature-title">{title}</span>
            <span className="m-feature-body">{body}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
