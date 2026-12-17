export interface Project {
	path: string;
	session: string | null;
}
export interface Model {
	provider: string;
	id: string;
	name: string;
	overContext?: boolean;
}
export interface ModelSettings {
	model: Model | null;
	levels: string[];
	level: string | null;
}
