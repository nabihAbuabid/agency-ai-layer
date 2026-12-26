import { startMockSurense } from "./server";

startMockSurense({ port: 4010 }).then(({ url, state }) => {
  console.log(`Mock Surense: ${url} (customers: ${state.customers.map((c) => c.idNumber).join(", ")})`);
});
