import { verbPosition } from "../../src/headless-driver-verbs.ts";
const w = (argv: string[], first: number) => console.log(argv.join(" "), "=>", verbPosition(argv, first));
w(["x", "--continue-pr", "work", "5"], 1);
w(["x", "--timeout", "30", "work", "5"], 1);
w(["x", "--unprep", "draft", "work", "5"], 1);
w(["x", "--restart", "work", "5"], 1);
