// Un comentario que cita RF-DEM-03 se valida, pero no cuenta como prueba.
describe("RF-DEM-02: edición", () => {
  it("guarda los cambios", () => {});
});

it("RF-DEM-01: da de alta con datos válidos", () => {});
it.each([1, 2])("RNF-DEM-01: el hogar %s no ve datos ajenos", () => {});

// Omitidas: se validan, pero no cuentan.
it.skip("RF-DEM-11: sincroniza", () => {});
it.todo("RF-DEM-12: traza");
describe.skip("RF-DEM-20: multimoneda", () => {
  it("convierte", () => {});
});
describe("RF-DEM-30: voz", () => {
  it.todo("dicta");
});
