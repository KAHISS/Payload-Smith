package com.acme.dto;

import jakarta.validation.constraints.NotBlank;

public abstract class BaseRequest {
    @NotBlank
    private String requestId;
    private String clientVersion;
}
