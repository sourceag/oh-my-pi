import elevation from "./elevation.svg?url";

/** Decorative architectural elevation for the light theme's empty conversation. */
export function PaperElevation() {
	return <img className="elevation" src={elevation} width="584" height="191" alt="" draggable={false} />;
}
