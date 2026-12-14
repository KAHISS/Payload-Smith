# Payloadsmith

![Payloadsmith — mock data forger](images/banner.jpg)

Payloadsmith forges realistic fake JSON payloads from your DTOs and schemas with one click, right in VS Code.

Open a DTO, click **⚡ Generate mock payload** above the class, and a ready-to-send JSON request body opens beside your code (and is copied to the clipboard).

```java
@Data
public class CreateCustomerRequest {          // ⚡ Generate mock payload | 📋 Copy | ☰ List
    @NotBlank @Size(min = 3, max = 60) private String fullName;
    @Email private String email;
    @CPF private String cpf;
    @Min(18) @Max(99) private int age;
    @Past @JsonFormat(pattern = "dd/MM/yyyy") private LocalDate birthDate;
    private List<AddressDto> addresses;
}
```

```json
{
  "fullName": "Morgana Braga",
  "email": "sarah44@yahoo.com",
  "cpf": "83031845633",
  "age": 46,
  "birthDate": "17/03/1984",
  "addresses": [{ "street": "Avenida Raul", "city": "Marcos do Norte", "state": "Acre" }]
}
```

## Supported frameworks

| Language | What is understood |
| --- | --- |
| **Java** (Spring Boot, Quarkus, Micronaut) | classes, records, enums, nested and inherited types, Lombok; Bean Validation (`@NotNull`, `@Size`, `@Min`, `@Email`, `@Pattern`, `@Past`, `@Digits`…), Hibernate `@CPF`/`@CNPJ`, Jackson (`@JsonProperty`, `@JsonIgnore`, `@JsonFormat`, `@JsonNaming`), OpenAPI `@Schema(example = …)` |
| **Kotlin** | data classes, enums, nullable types, default values, `@field:` annotations |
| **Python** (FastAPI, Pydantic v1/v2, SQLModel) | `BaseModel`, `Field(...)` constraints and aliases, `Annotated`, `Optional`/`X \| None`, `Literal`, `Enum`, `EmailStr`, `HttpUrl`, `alias_generator=to_camel`; also dataclasses, `TypedDict`, attrs, marshmallow and Django REST Framework serializers |
| **TypeScript** (NestJS, Express, Angular…) | interfaces, classes, `type` aliases, unions, enums, inline objects; class-validator, class-transformer `@Type`, Swagger `@ApiProperty` |
| **C#** (ASP.NET Core) | classes, records, enums; DataAnnotations (`[Required]`, `[StringLength]`, `[Range]`, `[EmailAddress]`…), `[JsonPropertyName]`; camelCase output like ASP.NET |
| **Go** (Gin, Echo, Fiber) | structs, embedded and inline structs, `json:"..."` tags, `validate`/`binding` tags, string "enums" from `const` blocks |

## How the data is chosen

1. An **example** declared in the code wins (`@Schema(example)`, `Field(examples=[...])`, `@ApiProperty({ example })`).
2. **Constraints** are respected: lengths, min/max, regex patterns (a matching string is generated), past/future dates, list sizes, enums and literals.
3. **Field names** pick the kind of data: `email`, `cpf`/`cnpj` (with valid check digits), `phone`, `zipCode`/`cep`, `price`, `birthDate`, `createdAt`, `avatarUrl`… in English and Portuguese.
4. Otherwise the **type** decides (UUID, date, decimal…).

Types declared in **other files** of the workspace are found and generated as well. Self-referencing types stop at the first repetition.

## Usage

- **CodeLens** above every DTO: *Generate mock payload*, *Copy*, *List* (an array of N items).
- **Command palette**: `Payloadsmith: Generate Mock Payload` (`Ctrl+Alt+M` / `Cmd+Alt+M`) uses the class under the cursor or asks which one.
- **Selection**: select a DTO pasted from anywhere and run the command to mock only that.
- **Invalid payloads** (*Invalid* CodeLens or `Payloadsmith: Generate Invalid Payload`): pick a validation rule to break, or *All cases* to get one payload per rule, each breaking only that rule. Handy for negative tests of your API.
- The ↻ button on the JSON tab regenerates the payload with new data.
- **Sidebar**: click the anvil icon in the Activity Bar to open the settings panel, with a one-click *Generate* button.

## Invalid payloads for negative tests

Every rule the DTO declares becomes a test case, and each case breaks **only that rule**, so you know exactly which validation should reject it:

| Rule in the code | Invalid value generated |
| --- | --- |
| required (`@NotNull`, `@NotBlank`, non-`Optional`, `[Required]`…) | field removed, or `null` |
| type | a string where a number is expected, a number where a string is expected… |
| `@Size` / `min_length` / `max_length` | one character fewer / more than allowed |
| `@Min` / `@Max` / `gt` / `le` / `[Range]` | just outside the limit |
| `@Pattern` / `pattern` | a string the regex rejects |
| `@Email`, CPF, CNPJ, UUID, URL, dates… | a malformed value |
| `@Past` / `@Future` | a date on the wrong side of today |
| list size | too few / too many items |
| enum / `Literal` | a value outside the allowed list |

Nested objects and list items are covered too (`addresses[0].street`). *All cases* returns a JSON object whose keys describe each case.

## Settings

Everything below can be changed visually in the **Payloadsmith sidebar panel** (anvil icon in the Activity Bar), for all projects or only for the current one, or in the regular VS Code settings.

| Setting | Default | Description |
| --- | --- | --- |
| `payloadsmith.locale` | `auto` | Language of the fake data: `en`, `pt_BR`, `pt_PT`, `es`, `fr`, `de`, `it`. `auto` follows VS Code. |
| `payloadsmith.optionalFields` | `include` | `include`, `omit` or `random` for optional/nullable fields. |
| `payloadsmith.naming` | `auto` | Force `camelCase`, `snake_case`, `PascalCase` or `kebab-case` keys. |
| `payloadsmith.arrayLength.min` / `.max` | `1` / `3` | Items per list when the DTO declares no limit. |
| `payloadsmith.maxDepth` | `4` | Maximum nesting depth. |
| `payloadsmith.seed` | `null` | Fixed seed for reproducible payloads. |
| `payloadsmith.output` | `both` | `both`, `editor` or `clipboard`. |
| `payloadsmith.codeLens.enabled` | `true` | Show the buttons above DTOs. |
| `payloadsmith.exclude` | build/vendor folders | Folders skipped when resolving types from other files. |

## Development

```bash
npm install
npm run build              # bundles to dist/extension.js
npm test                   # parser/generator unit tests
npm run test:integration   # runs the extension inside a real VS Code window
npm run package            # creates the .vsix
```

Press `F5` to launch an Extension Development Host with the `samples/` folder open.

Parsing is deliberately lightweight (no compiler or language server needed), so it works instantly on any project, with or without the language's extension installed.
